/**
 * `POST /api/struct/open` 的契约测试。
 *
 * 这个入口存在的唯一理由：`/api/solve` 恒严格打开，坏文档在演示里**没有**
 * 进入编辑器的路。所以这里锁三件事：
 *
 *  1. 两档模式的判定完全交给工作台（`service.open` / `analysisBlocked()`），
 *     HTTP 层不按 error code 数量猜；
 *  2. 响应的 `issues`（打开决策口径）与 `documentIssues`（展示口径）是两个
 *     口径，不能互相替代；
 *  3. `editable` 打开坏文档之后，快照的 `analysisBlocked` 必须为 `true`，
 *     而求解入口**仍然**拒绝它（求解不放宽）。
 *
 * 与 `solve.test.ts` 一样，用例不需要 femrs：`open` 不选求解器。
 *
 * HTTP 帧本身（进程 + 端口）不在这里起：`server.ts` 是带顶层副作用的可执行
 * 入口，测试无法 import 它；那一步由 `curl` 冒烟验证。本文件覆盖的是它调用的
 * 全部函数（`openRequest` / `buildStructSnapshot` / `solveRequest`），也就是
 * "POST → GET → POST" 三段之间真正的数据流。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CheckRegistry,
  FORMAT_VERSION,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import { MULTISTORY_SPECIALIZATION } from '@building-in-one/bio-plugin-struct-multistory'

import { buildWorkspace } from './model.ts'
import { toV6View } from '@building-in-one/bio-struct-analysis/test-only'
import { solveRequest } from './solve.ts'
import type { OpenAttempt, OpenFailure, OpenSuccess } from './struct-open.ts'
import { openRequest } from './struct-open.ts'
import { buildStructSnapshot } from './struct-snapshot.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/**
 * 不带求解器的工作台。
 *
 * `open()` 不需要求解器；装上 femrs 会让"打开闸门"的用例在未构建内核的
 * 环境里硬失败，测不到它本来要测的东西。
 */
function createWorkbench(
  specializations: StructSpecializationRegistry = new StructSpecializationRegistry(),
): StructWorkbench {
  return new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations,
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
}

/** 与演示 profile 同构：注入了 multistory 特化的工作台。 */
function createWorkbenchWithMultistory(): StructWorkbench {
  const specializations = new StructSpecializationRegistry()
  specializations.register(MULTISTORY_SPECIALIZATION)
  return createWorkbench(specializations)
}

/** 合法的门式刚架文档。 */
function portalFrame(): ProjectDocumentV8 {
  return buildWorkspace('portal-frame').document
}

/** 一份真实遗留 v9 形状的文档：当前钢框架夹具去掉 I part 下翼缘字段并标 v9。 */
function legacyV9Document(): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(buildWorkspace('steel-frame').document)) as {
    formatVersion: number
    frameSections?: { parts?: Record<string, unknown>[] }[]
  }
  for (const section of clone.frameSections ?? []) {
    for (const part of section.parts ?? []) {
      if (part['shape'] === 'I') {
        delete part['bottomFlangeWidth']
        delete part['bottomFlangeThickness']
      }
    }
  }
  clone.formatVersion = 9
  return clone as unknown as Record<string, unknown>
}

/**
 * 一棵**内容层**坏掉的文档：第一个材料的 E 为负。
 *
 * 不是文件层问题（版本 / 单位 / 顶层集合形状都对），所以 `editable` 应当允许
 * 打开、只禁止分析——这正是本入口要演示的场景。
 */
function documentWithInvalidMaterial(): ProjectDocumentV8 {
  const base = portalFrame()
  return {
    ...base,
    materials: base.materials.map((material, index) =>
      index === 0 ? { ...material, elastic: { ...material.elastic, E: -1 } } : material,
    ),
  }
}

/** 文件层坏掉的文档：单位制不是 SI。`editable` 也不该放宽。 */
function documentWithUnsupportedUnits(): ProjectDocumentV8 {
  // 断言说明：这是**故意**构造的非法文档（`units` 的类型是字面量 'SI'）。
  // 它只作为请求输入，由服务端校验器拒绝，不会进入任何计算路径。
  return { ...portalFrame(), units: 'mm' } as unknown as ProjectDocumentV8
}

/** 文件层坏掉的文档：格式版本不受支持。 */
function documentWithUnsupportedVersion(): ProjectDocumentV8 {
  // 断言说明同上：运行时非法的版本号，仅用于验证版本门。
  // 3 是上一版（v3 → v4 不做迁移）：用一个必然不支持的版本号验版本门。
  return { ...portalFrame(), formatVersion: 3 } as unknown as ProjectDocumentV8
}

/** 声明了 `multistory` 特化的合法文档（用于演示两个口径的差异）。 */
function documentDeclaringMultistory(): ProjectDocumentV8 {
  return { ...portalFrame(), specializations: [MULTISTORY_SPECIALIZATION.id] }
}

function expectOk(attempt: OpenAttempt): OpenSuccess {
  if (!attempt.ok) assert.fail(`期望打开成功，实际失败：${attempt.error}`)
  return attempt
}

function expectFailure(attempt: OpenAttempt): OpenFailure {
  if (attempt.ok) assert.fail('期望打开失败，实际成功')
  return attempt
}

/** 问题清单里是否出现了某个 code。 */
function hasCode(issues: readonly { readonly code: string }[], code: string): boolean {
  return issues.some((issue) => issue.code === code)
}

/* ────────────────────────────── strict ────────────────────────────── */

test('open/strict：合法文档 → 200，analysisBlocked=false，两个口径都在', () => {
  const attempt = openRequest(createWorkbench(), { document: portalFrame() })
  const result = expectOk(attempt)

  assert.equal(result.mode, 'strict', '缺省模式必须是 strict')
  assert.equal(result.analysisBlocked, false, '合法文档不应被禁止分析')
  assert.ok(Array.isArray(result.issues), 'issues 必须是数组')
  assert.ok(Array.isArray(result.documentIssues), 'documentIssues 必须是数组')
})

test('open/strict：内容层 error → 400，原因与 issues 都要能指出坏在哪', () => {
  const attempt = openRequest(createWorkbench(), {
    document: documentWithInvalidMaterial(),
    mode: 'strict',
  })
  const failure = expectFailure(attempt)

  // 错误消息由工作台给出（列出 code 与修法），HTTP 层原样透出。
  assert.match(failure.error, /文档不可自洽|拒绝打开/)
  assert.ok(
    hasCode(failure.issues, 'material-elastic-invalid'),
    `issues 应包含 material-elastic-invalid，实际：${JSON.stringify(failure.issues)}`,
  )
})

test('open/strict：显式 mode="strict" 与缺省行为一致', () => {
  const explicit = expectOk(
    openRequest(createWorkbench(), { document: portalFrame(), mode: 'strict' }),
  )
  const omitted = expectOk(openRequest(createWorkbench(), { document: portalFrame() }))
  assert.deepEqual(explicit, omitted)
})

/* ───────────────────────────── editable ───────────────────────────── */

test('open/editable：内容层 error → 200 + analysisBlocked=true，issues 带全部 error', () => {
  const attempt = openRequest(createWorkbench(), {
    document: documentWithInvalidMaterial(),
    mode: 'editable',
  })
  const result = expectOk(attempt)

  assert.equal(result.mode, 'editable')
  assert.equal(result.analysisBlocked, true, 'editable 打开坏文档必须禁止分析')
  const errors = result.issues.filter((issue) => issue.severity === 'error')
  assert.ok(errors.length > 0, '打开决策口径应列出内容层 error')
  assert.ok(hasCode(errors, 'material-elastic-invalid'))
  // 展示口径同样能看到这个 error（没有特化依赖时两份清单一致）。
  assert.ok(hasCode(result.documentIssues, 'material-elastic-invalid'))
})

test('open/editable：文件层 error（单位制）仍 400，不放宽', () => {
  const failure = expectFailure(
    openRequest(createWorkbench(), {
      document: documentWithUnsupportedUnits(),
      mode: 'editable',
    }),
  )
  assert.match(failure.error, /units-unsupported/)
  assert.ok(hasCode(failure.issues, 'units-unsupported'))
})

/* ────────────────────────── 请求体与版本门 ────────────────────────── */

test('open：mode 未知 → 400，不静默当 strict', () => {
  const failure = expectFailure(
    openRequest(createWorkbench(), { document: portalFrame(), mode: 'loose' }),
  )
  assert.match(failure.error, /打开模式/)
  assert.deepEqual(failure.issues, [], '请求本身不合法，没有可解释的文档问题')
})

test('open：mode 为 null → 400（不是"没传"）', () => {
  const failure = expectFailure(
    openRequest(createWorkbench(), { document: portalFrame(), mode: null }),
  )
  assert.match(failure.error, /打开模式/)
})

test('open：缺 document → 400，并说明打开的是文档', () => {
  const failure = expectFailure(openRequest(createWorkbench(), {}))
  assert.match(failure.error, /缺少 document/)
  assert.deepEqual(failure.issues, [])
})

test('open：document 不是对象 → 400，issues 报 document-malformed', () => {
  const failure = expectFailure(openRequest(createWorkbench(), { document: 42 }))
  assert.match(failure.error, /document-malformed/)
  assert.ok(hasCode(failure.issues, 'document-malformed'))
})

test('open：格式版本不受支持 → 400，issues 报 format-version-unsupported', () => {
  const failure = expectFailure(
    openRequest(createWorkbench(), { document: documentWithUnsupportedVersion() }),
  )
  assert.match(failure.error, /format-version-unsupported/)
  assert.ok(hasCode(failure.issues, 'format-version-unsupported'))
})

/* ─────────────────────── 两个口径：语义不同 ─────────────────────── */

test('open：已注入特化时，打开判定与展示口径都不再误报缺特化', () => {
  // 文档声明了 multistory 特化：
  //  - workbench 注入的 multistory 注册表现在也用于打开判定（B-05）；
  //  - 两个口径都不应再报 specialization-missing。
  // 这条用例同时把两条出口钉住：任一出口回到空注册表都会失败。
  const workbench = createWorkbenchWithMultistory()
  const result = expectOk(
    openRequest(workbench, { document: documentDeclaringMultistory(), mode: 'strict' }),
  )

  assert.equal(
    hasCode(result.issues, 'specialization-missing'),
    false,
    `打开决策口径不应再报缺特化（已注入），实际：${JSON.stringify(result.issues)}`,
  )
  assert.equal(
    hasCode(result.documentIssues, 'specialization-missing'),
    false,
    `展示口径不应再报缺特化（已注入），实际：${JSON.stringify(result.documentIssues)}`,
  )
})

test('open：失败回退的 issues 同样使用传入的宿主特化注册表', () => {
  const specializations = new StructSpecializationRegistry()
  specializations.register(MULTISTORY_SPECIALIZATION)
  const workbench = createWorkbench(specializations)
  const document: ProjectDocumentV8 = {
    ...portalFrame(),
    nextId: 100,
    specializations: [MULTISTORY_SPECIALIZATION.id],
    groups: [
      {
        id: 99,
        kind: 'storey',
        name: '1F',
        attributes: { elevation: '不是数字' },
      },
    ],
  }

  const bare = expectFailure(
    openRequest(workbench, { document, mode: 'strict' }),
  )
  assert.equal(
    hasCode(bare.issues, 'group-attributes-invalid'),
    false,
    '没传注册表时回退清单不知道插件规则，这是对照，证明下面不是恒真',
  )

  const wired = expectFailure(
    openRequest(workbench, { document, mode: 'strict' }, {}, { specializations }),
  )
  assert.ok(
    hasCode(wired.issues, 'group-attributes-invalid'),
    `传入注册表后，失败回退也必须看到 group-attributes-invalid，实际：${JSON.stringify(wired.issues)}`,
  )
})

test('open：响应是 JSON 安全的普通数据（可直接 json() 写出）', () => {
  const attempt = openRequest(createWorkbench(), {
    document: documentWithInvalidMaterial(),
    mode: 'editable',
  })
  const roundTripped = JSON.parse(JSON.stringify(attempt)) as OpenAttempt
  assert.deepEqual(roundTripped, attempt)
})

/* ─────────────────────────── 端到端链路 ─────────────────────────── */

test('端到端：editable 打开坏文档 → 快照 analysisBlocked=true → solve 被拒', async () => {
  const workbench = createWorkbench()
  const broken = documentWithInvalidMaterial()

  // 1) POST /api/struct/open（editable）
  const opened = expectOk(openRequest(workbench, { document: broken, mode: 'editable' }))
  assert.equal(opened.analysisBlocked, true)

  // 2) GET /api/struct/state：同一服务实例的快照必须是"只能编辑"
  const snapshot = buildStructSnapshot(workbench)
  assert.equal(snapshot.analysisBlocked, true, '刷新页面后也必须恢复"只能编辑"')
  assert.ok(
    snapshot.documentIssues !== undefined &&
      hasCode(snapshot.documentIssues, 'material-elastic-invalid'),
    '快照仍应能展示坏在哪',
  )

  // 3) POST /api/solve：**恒严格**，坏文档必须被拒
  await assert.rejects(
    solveRequest(workbench, { document: broken }),
    /文档不可自洽|material-E-invalid/,
    '求解入口不能跟着 editable 放宽',
  )
})

test('open：v9 文档经打开入口迁移为 v10（I part 下翼缘 = 上翼缘）', () => {
  const workbench = createWorkbench()
  const opened = expectOk(openRequest(workbench, { document: legacyV9Document() }))
  assert.equal(opened.analysisBlocked, false, '迁移后的合法 v9 文档应可分析')
  const document = workbench.document()
  assert.equal(document.formatVersion, FORMAT_VERSION)
  const hPart = document.frameSections.find((section) => section.name === 'H400×300×10×16')
    ?.parts[0]
  assert.ok(hPart?.shape === 'I')
  assert.equal(hPart.bottomFlangeWidth, hPart.flangeWidth)
  assert.equal(hPart.bottomFlangeThickness, hPart.flangeThickness)
})

test('open：v8 及更早文档一律 400（不再支持读取）', () => {
  // 用 v7 → v6 只读投影造出旧形状（仅测试：产品路径不产生 v6 文档）。
  const current = toV6View(portalFrame())
  for (const version of [4, 5, 6, 8]) {
    const legacy = { ...current, formatVersion: version } as unknown as ProjectDocument
    const failure = expectFailure(openRequest(createWorkbench(), { document: legacy }))
    assert.match(failure.error, /format-version-unsupported/)
    assert.match(failure.error, /只支持 v10/)
    assert.ok(
      hasCode(failure.issues, 'format-version-unsupported'),
      `v${version} 的 issues 必须点名 format-version-unsupported`,
    )
  }
})

test('端到端：strict 打开好文档 → 快照 analysisBlocked=false（可分析）', async () => {
  const workbench = createWorkbench()
  const opened = expectOk(openRequest(workbench, { document: portalFrame() }))
  assert.equal(opened.analysisBlocked, false)
  assert.equal(buildStructSnapshot(workbench).analysisBlocked, false)
})
