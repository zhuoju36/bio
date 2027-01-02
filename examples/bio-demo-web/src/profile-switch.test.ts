/**
 * `src/profile-switch.ts` 的契约测试。
 *
 * 钉住的是**决策点与顺序**，不是行覆盖：
 *
 *  - 成功切换的副作用顺序（dispose → 清会话 → apply）、active/能力/客户端
 *    模块重建、选择持久化；
 *  - 三条保护（求解中 409、有文档未确认 409、串行切换 409）都在 dispose
 *    **之前**拒绝，不能出现"拒绝之前先销毁了服务"；
 *  - apply 失败要回滚到原 profile；回滚也失败则进入 profile-unavailable，
 *    绝不发布半切换状态；
 *  - 切换期间 active = null，HTTP 兜底 503 的 code/message 可判定；
 *  - 启动优先级 env > 持久化 > 默认，持久化文件损坏/未知 id 不阻塞启动。
 *
 * 真机验收（真实 HTTP + Playwright）在 `docs/ui-mockups/real/p86-acceptance.mjs`，
 * 这里只跑纯状态机；runtime 用注入替身，不启动 cordis。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { BioProfile, PluginManifest } from '@building-in-one/bio-core'
import type { ApplyReport } from '@building-in-one/bio-host'

import {
  ACTIVE_PROFILE_FILE,
  NO_CAPABILITIES,
  ProfileSwitchController,
  appendProfileSwitchHint,
  applyProblem,
  capabilitiesOf,
  clientModulesOf,
  createActiveProfileStore,
  profileUnavailableResponse,
  resolveStartupProfile,
} from './profile-switch.ts'
import type {
  ActiveProfileStore,
  ProfileEnvironment,
  ProfilePreflightFailure,
  ProfileSwitchRuntime,
} from './profile-switch.ts'
import {
  ARCH_SCHEME_PROFILE,
  CAD_ONLY_PROFILE,
  MODELING_PROFILE,
  PROFILES,
  STRUCT_PROFILE,
  findProfile,
} from './profiles.ts'
import { applyOverrides } from './plugin-overrides.ts'
import { preflightDraftModule } from './draft-module.ts'

/** 造一份装配报告：默认全部成功。 */
function report(
  applied: readonly string[],
  failed: readonly { readonly id: string; readonly reason: string }[] = [],
): ApplyReport {
  return {
    applied: applied.map((pluginId) => ({ pluginId, entryId: pluginId })),
    failed,
    degraded: [],
    disabled: [],
  }
}

/** struct profile 的完整装配（与真实环境一致的能力集合；**不含 CAD**）。 */
const STRUCT_REPORT = report([
  'bio-plugin-ai',
  'bio-plugin-command',
  'bio-plugin-viewport',
  'bio-plugin-struct-workbench',
  'bio-plugin-library-cn',
  'bio-plugin-struct-solver-femrs',
  'bio-plugin-struct',
  'bio-plugin-struct-tools',
  'bio-plugin-norm-cn',
  'bio-plugin-norm-cn-combinations',
  'bio-plugin-steel-design',
  'bio-plugin-concrete-design',
  'bio-plugin-aluminum-design',
  'bio-plugin-timber-design',
  'bio-plugin-struct-drawings',
  'bio-plugin-struct-material-takeoff',
  'bio-plugin-struct-quantity-takeoff',
  'bio-plugin-files',
])

const CAD_REPORT = report(['bio-plugin-command', 'bio-plugin-cad', 'bio-plugin-ai'])

/** arch-scheme 的完整装配：**AI + 命令 + 三维视口 + 三维 CAD + 日照/场地/指标/体块 addon**（按 layers 顺序）。 */
const ARCH_REPORT = report([
  'bio-plugin-ai',
  'bio-plugin-command',
  'bio-plugin-viewport',
  'bio-plugin-cad3d',
  'bio-plugin-sunlight',
  'bio-plugin-site',
  'bio-plugin-metrics',
  'bio-plugin-arch-mass',
])

/** 内存 store：记录每次写，用来断言"失败切换不持久化"。 */
interface MemoryStore extends ActiveProfileStore {
  readonly writes: string[]
  value: string | undefined
}

function memoryStore(): MemoryStore {
  const writes: string[] = []
  const store: MemoryStore = {
    writes,
    value: undefined,
    read(): string | undefined {
      return store.value
    },
    write(profileId: string): void {
      writes.push(profileId)
      store.value = profileId
    },
  }
  return store
}

/** 只用于 clientDirs 的目录解析替身。 */
function resolveClientDir(manifest: PluginManifest): string | undefined {
  return manifest.client === undefined ? undefined : `/fake/${manifest.id}`
}

/** 记录调用顺序的 runtime 替身（apply 的行为由测试逐次给出）。 */
function createRuntime(
  events: string[],
  applyFn: (profile: BioProfile) => Promise<ApplyReport>,
  disposeFn: () => Promise<void> = async () => {},
): ProfileSwitchRuntime {
  return {
    async apply(profile) {
      events.push(`apply:${profile.id}`)
      return await applyFn(profile)
    },
    async dispose() {
      events.push('dispose')
      await disposeFn()
    },
  }
}

interface HarnessOptions {
  readonly events?: string[]
  readonly runtime?: ProfileSwitchRuntime
  readonly hasActiveDocument?: () => boolean
  readonly isBusy?: () => boolean
  readonly isReconfigureBusy?: () => boolean
  readonly store?: MemoryStore
  readonly onChange?: (environment: ProfileEnvironment | null) => void
  readonly warn?: (message: string) => void
  /** 装配前预检替身；缺省放行（大多数测试只关心切换状态机本身）。 */
  readonly preflight?: (target: BioProfile) => ProfilePreflightFailure | undefined
  /** 插件开关替身：把基础 profile 过滤成实际装配版本（缺省不过滤）。 */
  readonly resolveProfile?: (profile: BioProfile) => BioProfile
  readonly initialProfile?: BioProfile
  readonly initialReport?: ApplyReport
}

/** 已用 struct profile 初始化的控制器（大多数测试的起点）。 */
function harness(options: HarnessOptions = {}) {
  const events = options.events ?? []
  const resets: number[] = []
  const store: MemoryStore = options.store ?? memoryStore()
  const warnings: string[] = []
  const changes: (ProfileEnvironment | null)[] = []
  const preflightCalls: string[] = []
  const runtime =
    options.runtime ??
    createRuntime(events, async (profile) =>
      profile.id === 'struct'
        ? STRUCT_REPORT
        : profile.id === 'arch-scheme'
          ? ARCH_REPORT
          : CAD_REPORT,
    )
  const controller = new ProfileSwitchController({
    runtime,
    store,
    resolveClientDir,
    hasActiveDocument: options.hasActiveDocument ?? (() => false),
    isBusy: options.isBusy ?? (() => false),
    ...(options.isReconfigureBusy === undefined
      ? {}
      : { isReconfigureBusy: options.isReconfigureBusy }),
    resetSession: () => {
      resets.push(1)
      events.push('reset-session')
    },
    onChange: (environment) => {
      changes.push(environment)
      options.onChange?.(environment)
    },
    preflight: (target) => {
      preflightCalls.push(target.id)
      return options.preflight?.(target)
    },
    ...(options.resolveProfile === undefined ? {} : { resolveProfile: options.resolveProfile }),
    warn: (message) => {
      warnings.push(message)
      options.warn?.(message)
    },
  })
  controller.initialize(
    options.initialProfile ?? STRUCT_PROFILE,
    options.initialReport ?? STRUCT_REPORT,
  )
  return { controller, events, resets, store, warnings, changes, runtime, preflightCalls }
}

/**
 * 与 `server.ts` 相同的接线：目标需要 CAD 时解析 DRAFT_MODULE，失败转成预检失败。
 * 这里刻意不注入 `process.env`，环境完全由测试参数决定。
 */
function draftPreflight(
  env: Readonly<Record<string, string | undefined>>,
): (target: BioProfile) => ProfilePreflightFailure | undefined {
  return (target) => {
    const result = preflightDraftModule({ profile: target, env, phase: 'switch' })
    if (result.ok) return undefined
    return { status: result.status, code: result.code, message: result.message }
  }
}

test('切换成功：dispose → resetSession → apply(target)，active/能力/客户端模块重建并持久化', async () => {
  const { controller, events, resets, store, changes } = harness()
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, true)
  assert.equal(result.status, 200)
  // 顺序是契约：先销毁旧服务，再清会话，最后装配新 profile。
  assert.deepEqual(events, ['dispose', 'reset-session', 'apply:cad-only'])
  assert.equal(resets.length, 1, '会话必须清空恰好一次')

  const active = controller.active
  assert.ok(active !== null)
  assert.equal(active.active.profile.id, 'cad-only')
  assert.deepEqual(active.active.capabilities, {
    cad: true,
    cad3d: false,
    struct: false,
    structAnalysis: false,
    ai: true,
    viewport3d: false,
    normCn: false,
  })
  assert.deepEqual(
    active.active.clientModules.map((item) => item.id),
    ['bio-plugin-command', 'bio-plugin-cad', 'bio-plugin-ai'],
  )
  assert.equal(
    active.active.clientModules[0]?.client,
    '/plugins/bio-plugin-command/index.js',
    '命令运行时先于 CAD 下发，保证 CAD 注册 provider 时命令服务已存在',
  )
  assert.equal(
    active.active.clientModules.find((item) => item.id === 'bio-plugin-cad')?.client,
    '/plugins/bio-plugin-cad/index.js',
  )
  assert.equal(active.clientDirs.get('bio-plugin-cad'), '/fake/bio-plugin-cad')

  assert.equal(store.read(), 'cad-only', '成功切换必须持久化选择')
  assert.deepEqual(
    changes.map((environment) => environment?.active.profile.id ?? null),
    ['struct', null, 'cad-only'],
    'onChange 必须看到 struct → null（切换中） → cad-only',
  )

  if (!result.ok) assert.fail('应成功')
  assert.equal(result.body.profile.id, 'cad-only')
  assert.equal(result.body.persisted, true)
  assert.deepEqual(
    result.body.availableProfiles.map((item) => item.id),
    ['cad-only', 'modeling', 'arch-scheme', 'struct', 'bim'],
  )
})

test('空文档无需 confirm：没有打开文档时直接切换', async () => {
  const { controller } = harness({ hasActiveDocument: () => false })
  const result = await controller.switchTo('cad-only')
  assert.equal(result.ok, true)
})

test('有打开文档且未 confirm：409 profile-switch-needs-confirm，且不销毁任何服务', async () => {
  const { controller, events, store } = harness({ hasActiveDocument: () => true })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'profile-switch-needs-confirm')
  assert.match(result.body.error.message, /未保存的修改会丢失/)
  assert.deepEqual(events, [], '保护必须在 dispose 之前拒绝')
  assert.deepEqual(store.writes, [])
  assert.equal(controller.active?.active.profile.id, 'struct')
})

test('有打开文档 + confirm:true：允许切换', async () => {
  const { controller } = harness({ hasActiveDocument: () => true })
  const result = await controller.switchTo('cad-only', { confirm: true })
  assert.equal(result.ok, true)
})

test('正在求解/有进行中请求：409 profile-switch-busy，不销毁', async () => {
  const { controller, events } = harness({ isBusy: () => true })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'profile-switch-busy')
  assert.deepEqual(events, [])
})

test('目标 apply 抛错：回滚到原 profile，返回 500 且不持久化新选择', async () => {
  const events: string[] = []
  let calls = 0
  const runtime = createRuntime(events, async (profile) => {
    calls += 1
    // 预检不注入（等价于"预检漏过"）：这里钉的是 apply 抛错后的回滚契约。
    if (profile.id === 'cad-only') throw new Error('femrs 插件构造失败')
    return STRUCT_REPORT
  })
  const { controller, store } = harness({ events, runtime })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 500)
  assert.equal(result.body.error.code, 'profile-switch-failed')
  assert.match(result.body.error.message, /已回滚到原 profile/)
  assert.match(result.body.error.message, /femrs 插件构造失败/)
  // dispose → reset → apply(目标) → dispose(残留) → apply(原 profile)
  assert.deepEqual(events, [
    'dispose',
    'reset-session',
    'apply:cad-only',
    'dispose',
    'apply:struct',
  ])
  assert.equal(calls, 2)
  assert.equal(controller.active?.active.profile.id, 'struct')
  assert.deepEqual(store.writes, [], '失败切换不应改变持久化选择')
})

test('目标装配报告有 failed：视同失败并回滚（不发布半套能力）', async () => {
  const events: string[] = []
  const runtime = createRuntime(events, async (profile) =>
    profile.id === 'cad-only'
      ? report(['bio-plugin-cad'], [{ id: 'bio-plugin-ai', reason: 'AI 插件构造失败' }])
      : STRUCT_REPORT,
  )
  const { controller } = harness({ events, runtime })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 500)
  assert.match(result.body.error.message, /AI 插件构造失败/)
  assert.equal(controller.active?.active.profile.id, 'struct')
})

test('回滚也失败：进入 profile-unavailable，active=null，HTTP 兜底 503 可判定', async () => {
  const warnings: string[] = []
  const runtime = createRuntime(
    [],
    async (profile) => {
      throw new Error(profile.id === 'cad-only' ? '目标装配失败' : '原 profile 也装不起来')
    },
    async () => {},
  )
  const { controller } = harness({ runtime, warn: (message) => warnings.push(message) })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 500)
  assert.equal(result.body.error.code, 'profile-switch-rollback-failed')
  assert.equal(controller.active, null)
  assert.equal(controller.unavailableReason(), 'profile-unavailable')
  const payload = profileUnavailableResponse('profile-unavailable', '原 profile 也装不起来')
  assert.ok(payload !== null)
  assert.equal(payload.status, 503)
  assert.equal(payload.body.error.code, 'profile-unavailable')
  assert.match(payload.body.error.message, /重启演示服务/)
  assert.ok(warnings.some((message) => message.includes('回滚失败')))
})

test('切换期间 active=null：HTTP 兜底 503 profile-switching，完成后恢复', async () => {
  const events: string[] = []
  let releaseDispose: (() => void) | undefined
  const disposeGate = new Promise<void>((resolve) => {
    releaseDispose = resolve
  })
  const runtime = createRuntime(
    events,
    async () => CAD_REPORT,
    async () => await disposeGate,
  )
  const { controller } = harness({ events, runtime })

  const pending = controller.switchTo('cad-only')
  // 让 switchTo 跑到 dispose 的 await 处（publish(null) 在第一个 await 之前同步执行）。
  await Promise.resolve()
  const duringSwitch = controller.active
  assert.equal(duringSwitch, null, '切换期间 active 必须为 null')
  assert.equal(controller.unavailableReason(), 'profile-switching')
  const payload = profileUnavailableResponse('profile-switching')
  assert.ok(payload !== null)
  assert.equal(payload.status, 503)
  assert.equal(payload.body.error.code, 'profile-switching')
  assert.match(payload.body.error.message, /正在切换专业/)

  releaseDispose?.()
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(controller.active?.active.profile.id, 'cad-only')
  assert.equal(controller.unavailableReason(), null)
})

test('串行保护：切换进行中再来一次切换 → 409 profile-switch-in-progress', async () => {
  const events: string[] = []
  let releaseDispose: (() => void) | undefined
  const disposeGate = new Promise<void>((resolve) => {
    releaseDispose = resolve
  })
  const runtime = createRuntime(events, async () => CAD_REPORT, async () => await disposeGate)
  const { controller } = harness({ events, runtime })

  const first = controller.switchTo('cad-only')
  await Promise.resolve()
  const second = await controller.switchTo('struct')
  assert.equal(second.ok, false)
  if (!second.ok) {
    assert.equal(second.status, 409)
    assert.equal(second.body.error.code, 'profile-switch-in-progress')
  }
  releaseDispose?.()
  assert.equal((await first).ok, true)
})

test('未知 profile：400 profile-unknown，不销毁', async () => {
  const { controller, events } = harness()
  const result = await controller.switchTo('arch')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 400)
  assert.equal(result.body.error.code, 'profile-unknown')
  // 错误文案必须列出**全部**可用 profile（新增 profile 不能被漏掉）。
  assert.match(result.body.error.message, /cad-only \/ modeling \/ arch-scheme \/ struct/)
  assert.deepEqual(events, [])
})

test('切到当前 profile：200 + unchanged，不 dispose/apply/持久化', async () => {
  const { controller, events, store } = harness()
  const result = await controller.switchTo('struct')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.body.unchanged, true)
  assert.deepEqual(events, [])
  assert.deepEqual(store.writes, [])
})

test('切到 arch-scheme：dispose 旧 struct → 装配 AI/命令运行时/三维 CAD/日照/场地/指标/体块 addon，能力表含 cad3d / ai', async () => {
  const { controller, events, store, changes } = harness()
  const result = await controller.switchTo('arch-scheme')

  assert.equal(result.ok, true)
  assert.equal(result.status, 200)
  assert.deepEqual(events, ['dispose', 'reset-session', 'apply:arch-scheme'])
  if (!result.ok) return
  assert.equal(result.body.profile.id, 'arch-scheme')
  assert.equal(result.body.profile.name, '建筑方案')
  assert.deepEqual(
    result.body.clientModules.map((item) => item.id),
    [
      'bio-plugin-ai',
      'bio-plugin-command',
      'bio-plugin-viewport',
      'bio-plugin-cad3d',
      'bio-plugin-sunlight',
      'bio-plugin-site',
      'bio-plugin-metrics',
      'bio-plugin-arch-mass',
    ],
  )
  assert.deepEqual(controller.active?.active.capabilities, {
    cad: false,
    cad3d: true,
    struct: false,
    structAnalysis: false,
    ai: true,
    viewport3d: true,
    normCn: false,
  })
  assert.equal(store.read(), 'arch-scheme', '成功切换必须持久化选择')
  assert.deepEqual(
    changes.map((environment) => environment?.active.profile.id ?? null),
    ['struct', null, 'arch-scheme'],
    'onChange 必须看到 struct → null（切换中） → arch-scheme',
  )
  // 切过去后旧的 struct 能力不能再被读到。
  const oldStructState = capabilitiesOf(ARCH_REPORT)
  assert.equal(oldStructState.struct, false)
  assert.equal(oldStructState.structAnalysis, false)
})

test('arch-scheme 可被启动选择读回（env 与持久化）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-profile-switch-arch-'))
  try {
    const store = createActiveProfileStore(dir)
    store.write('arch-scheme')
    const persisted = resolveStartupProfile({ store })
    assert.equal(persisted.source, 'persisted')
    assert.equal(persisted.profile.id, 'arch-scheme')
    const fromEnv = resolveStartupProfile({ envProfile: 'arch-scheme', store })
    assert.equal(fromEnv.source, 'env')
    assert.equal(fromEnv.profile.id, 'arch-scheme')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('clientModules 只下发装配成功的插件；failed 的不下发', () => {
  const modules = clientModulesOf(CAD_ONLY_PROFILE, report(['bio-plugin-command', 'bio-plugin-cad'], [
    { id: 'bio-plugin-ai', reason: '构造失败' },
  ]))
  assert.deepEqual(modules.map((item) => item.id), ['bio-plugin-command', 'bio-plugin-cad'])
})

test('profile 清单：arch-scheme 装 AI + 命令运行时 + 三维视口 + 三维 CAD + 日照/场地/指标/体块 addon', () => {
  const manifests = ARCH_SCHEME_PROFILE.layers.flatMap((layer) => layer.manifests)
  assert.deepEqual(
    manifests.map((manifest) => manifest.id),
    [
      'bio-plugin-ai',
      'bio-plugin-speech',
      'bio-plugin-command',
      'bio-plugin-viewport',
      'bio-plugin-cad3d',
      // ADR-0064 M1：日照是 addon 层，排在 base 四层之后。
      'bio-plugin-sunlight',
      // ADR-0065 M0：场地是第二个 addon 层，排在日照之后。
      'bio-plugin-site',
      // ADR-0067 M1：指标是第三个 addon 层，排在场地之后。
      'bio-plugin-metrics',
      // ADR-0066 M1：体块是第四个 addon 层，排在指标之后。
      'bio-plugin-arch-mass',
    ],
    '建筑方案 = AI + 命令运行时 + 三维视口 + 三维 CAD + 日照/场地/指标/体块 addon（不混结构/CAD2D）',
  )
  const ai = manifests[0]
  assert.ok(ai !== undefined)
  assert.equal(ai.entry, '@building-in-one/bio-plugin-ai')
  assert.equal(ai.client, './client/index.js')
  assert.deepEqual(ai.provides, ['ai'])
  assert.deepEqual(ai.capabilities, ['ai.chat'])
  const speech = manifests[1]
  assert.ok(speech !== undefined)
  assert.equal(speech.entry, '@building-in-one/bio-plugin-speech')
  assert.equal(speech.client, undefined)
  assert.deepEqual(speech.provides, ['speech'])
  assert.deepEqual(speech.capabilities, ['ai.speech'])
  const command = manifests[2]
  assert.ok(command !== undefined)
  assert.equal(command.entry, '@building-in-one/bio-plugin-command')
  assert.equal(command.client, './client/index.js')
  assert.deepEqual(command.capabilities, ['bio.command.dock'])
  const viewport = manifests[3]
  assert.ok(viewport !== undefined)
  assert.equal(viewport.entry, '@building-in-one/bio-plugin-viewport')
  assert.equal(viewport.client, './client/index.js')
  assert.deepEqual(viewport.provides, ['viewport3d'])
  assert.deepEqual(viewport.capabilities, ['viewport3d'])
  const cad3d = manifests[4]
  assert.ok(cad3d !== undefined)
  assert.equal(cad3d.entry, '@building-in-one/bio-plugin-cad3d')
  assert.equal(cad3d.client, './client/index.js')
  assert.deepEqual(cad3d.provides, ['cad3d'])
  assert.deepEqual(cad3d.capabilities, ['cad3d'])
  const sunlight = manifests[5]
  assert.ok(sunlight !== undefined)
  assert.equal(sunlight.entry, '@building-in-one/bio-plugin-sunlight')
  assert.equal(sunlight.client, './client/index.js')
  assert.deepEqual(sunlight.provides, ['sunlight'])
  assert.deepEqual(sunlight.capabilities, ['sunlight'])
  const site = manifests[6]
  assert.ok(site !== undefined)
  assert.equal(site.entry, '@building-in-one/bio-plugin-site')
  assert.equal(site.client, './client/index.js')
  assert.deepEqual(site.provides, ['site'])
  assert.deepEqual(site.capabilities, ['site'])
  const metrics = manifests[7]
  assert.ok(metrics !== undefined)
  assert.equal(metrics.entry, '@building-in-one/bio-plugin-metrics')
  assert.equal(metrics.client, './client/index.js')
  assert.deepEqual(metrics.provides, ['metrics'])
  assert.deepEqual(metrics.capabilities, ['metrics'])
  const archMass = manifests[8]
  assert.ok(archMass !== undefined)
  assert.equal(archMass.entry, '@building-in-one/bio-plugin-arch-mass')
  assert.equal(archMass.client, './client/index.js')
  assert.deepEqual(archMass.provides, ['arch-mass'])
  assert.deepEqual(archMass.capabilities, ['arch-mass'])
  assert.equal(ARCH_SCHEME_PROFILE.id, 'arch-scheme')
  assert.equal(ARCH_SCHEME_PROFILE.name, '建筑方案')
  assert.equal(findProfile('arch-scheme'), ARCH_SCHEME_PROFILE)
  assert.deepEqual(
    PROFILES.map((profile) => profile.id),
    ['cad-only', 'modeling', 'arch-scheme', 'struct', 'bim'],
  )
})

test('profile 清单：struct 不装 CAD 插件，cad-only 保持 CAD 基线', () => {
  const manifestsOf = (profile: BioProfile) =>
    profile.layers.flatMap((layer) => layer.manifests)
  const structIds = manifestsOf(STRUCT_PROFILE).map((manifest) => manifest.id)
  assert.equal(structIds.includes('bio-plugin-cad'), false, 'struct 的清单里不能出现 bio-plugin-cad')
  assert.deepEqual(structIds, [
    'bio-plugin-ai',
    'bio-plugin-speech',
    'bio-plugin-command',
    'bio-plugin-viewport',
    'bio-plugin-struct-workbench',
    'bio-plugin-library-cn',
    'bio-plugin-struct-solver-femrs',
      'bio-plugin-struct',
    'bio-plugin-struct-tools',
    'bio-plugin-norm-cn',
    'bio-plugin-norm-cn-combinations',
    'bio-plugin-steel-design',
    'bio-plugin-concrete-design',
    'bio-plugin-aluminum-design',
    'bio-plugin-timber-design',
    'bio-plugin-struct-drawings',
    'bio-plugin-struct-material-takeoff',
    'bio-plugin-struct-quantity-takeoff',
    'bio-plugin-files',
  ])
  // 软依赖也不写：否则装配报告会把"故意不装 CAD"报成降级噪声。
  for (const manifest of manifestsOf(STRUCT_PROFILE)) {
    assert.equal(
      (manifest.recommends ?? []).includes('bio-plugin-cad'),
      false,
      `${manifest.id} 不应 recommend bio-plugin-cad`,
    )
  }
  const cadIds = manifestsOf(CAD_ONLY_PROFILE).map((manifest) => manifest.id)
  assert.deepEqual(
    cadIds,
    ['bio-plugin-command', 'bio-plugin-cad', 'bio-plugin-files', 'bio-plugin-ai', 'bio-plugin-speech'],
    'cad-only = 命令运行时 + CAD + 工作区 + AI（P342 起命令坞由薄插件注册）',
  )
})

test('能力由装配报告推导，不访问运行时', () => {
  assert.deepEqual(capabilitiesOf(CAD_REPORT), {
    cad: true,
    cad3d: false,
    struct: false,
    structAnalysis: false,
    ai: true,
    viewport3d: false,
    normCn: false,
  })
  assert.deepEqual(capabilitiesOf(report([])), NO_CAPABILITIES)
  assert.deepEqual(
    capabilitiesOf(STRUCT_REPORT),
    // struct 不装 CAD：cad 能力必须是 false，否则路由会把 /api/draft/* 当成可用。
    {
      cad: false,
      cad3d: false,
      struct: true,
      structAnalysis: true,
      ai: true,
      viewport3d: true,
      normCn: true,
    },
  )
  assert.deepEqual(
    capabilitiesOf(ARCH_REPORT),
    // arch-scheme 装 AI、三维视口与三维 CAD：CAD2D / 结构能力为 false（路由据此 503）。
    {
      cad: false,
      cad3d: true,
      struct: false,
      structAnalysis: false,
      ai: true,
      viewport3d: true,
      normCn: false,
    },
  )
})

test('装配失败判定：failed 非空、或一个都没装上都算失败', () => {
  assert.equal(applyProblem(STRUCT_REPORT), undefined)
  assert.match(applyProblem(report([], [{ id: 'x', reason: '坏' }])) ?? '', /装配失败：x（坏）/)
  assert.match(applyProblem(report([])) ?? '', /没有任何插件装配成功/)
})

test('能力缺失 503 追加切换指引；其它 503 与切换期 503 不掺和', () => {
  const hinted = appendProfileSwitchHint({
    error: '当前 profile（cad-only）没有装配结构插件，无法提取构件。',
  }) as { error: string }
  assert.match(hinted.error, /切换专业/)
  assert.ok(hinted.error.includes('可在「文件 → 系统 → 切换专业」'))

  const nested = appendProfileSwitchHint({
    error: { code: 'capability-missing', message: '当前 profile（cad-only）没有装配结构工作台。', field: 'document' },
  }) as { error: { message: string } }
  assert.match(nested.error.message, /切换专业/)

  // 幂等：已经带指引的不重复追加。
  const again = appendProfileSwitchHint(hinted) as { error: string }
  assert.equal(again.error, hinted.error)

  // 非能力缺失的 503（如求解器缺内核）不改写。
  const solver = { error: '找不到 femrs WASM 产物' }
  assert.equal(appendProfileSwitchHint(solver), solver)
  const switchingBody = profileUnavailableResponse('profile-switching')?.body
  assert.equal(appendProfileSwitchHint(switchingBody), switchingBody)
})

test('持久化启动优先级：env > 持久化选择 > 默认 struct', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-profile-switch-startup-'))
  try {
    const store = createActiveProfileStore(dir)
    const first = resolveStartupProfile({ store })
    assert.equal(first.source, 'default')
    assert.equal(first.profile.id, 'struct')

    store.write('cad-only')
    const persisted = resolveStartupProfile({ store })
    assert.equal(persisted.source, 'persisted')
    assert.equal(persisted.profile.id, 'cad-only')

    const fromEnv = resolveStartupProfile({ envProfile: 'struct', store })
    assert.equal(fromEnv.source, 'env')
    assert.equal(fromEnv.profile.id, 'struct', 'BIO_PROFILE 必须能覆盖持久化选择')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('持久化文件未知 id：告警并退回默认；BIO_PROFILE 未知 id：启动即报错', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-profile-switch-bad-'))
  try {
    writeFileSync(join(dir, ACTIVE_PROFILE_FILE), '{"profileId":"arch"}\n')
    const warnings: string[] = []
    const choice = resolveStartupProfile({
      store: createActiveProfileStore(dir),
      warn: (message) => warnings.push(message),
    })
    assert.equal(choice.profile.id, 'struct')
    assert.equal(choice.source, 'default')
    assert.ok(warnings.some((message) => message.includes('arch')))

    assert.throws(
      () => resolveStartupProfile({ envProfile: 'arch', store: createActiveProfileStore(dir) }),
      /未知 profile：arch/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('持久化文件损坏：告警并退回默认，不阻塞启动', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-profile-switch-corrupt-'))
  try {
    writeFileSync(join(dir, ACTIVE_PROFILE_FILE), '{not json')
    const warnings: string[] = []
    const choice = resolveStartupProfile({
      store: createActiveProfileStore(dir, { warn: (message) => warnings.push(message) }),
      warn: (message) => warnings.push(message),
    })
    assert.equal(choice.profile.id, 'struct')
    assert.ok(warnings.some((message) => message.includes('不是合法 JSON')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('持久化是原子写：落盘内容可读、目录里不残留临时文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-profile-switch-store-'))
  try {
    const store = createActiveProfileStore(dir)
    store.write('cad-only')
    const parsed = JSON.parse(readFileSync(join(dir, ACTIVE_PROFILE_FILE), 'utf8')) as {
      profileId: string
    }
    assert.equal(parsed.profileId, 'cad-only')
    assert.deepEqual(readdirSync(dir), [ACTIVE_PROFILE_FILE], '不应留下 .tmp 文件')
    assert.equal(store.read(), 'cad-only')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ── 装配前预检（CAD 的 DRAFT_MODULE）────────────────────────── */

test('目标含 CAD 但 DRAFT_MODULE 未设置：409 draft-module-missing，且不 dispose/apply/publish(null)', async () => {
  const { controller, events, store, changes } = harness({ preflight: draftPreflight({}) })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'draft-module-missing')
  // 可操作文案：谁需要 CAD、缺什么、怎么补、还能退到哪。
  assert.match(result.body.error.message, /目标 profile（cad-only）需要 CAD 插件/)
  assert.match(result.body.error.message, /未配置图纸解析组件/)
  assert.match(result.body.error.message, /安装并配置图纸解析组件/)
  assert.match(result.body.error.message, /继续使用结构套件/)

  // 关键契约：失败发生在 dispose 之前，原环境完整，没有半切换。
  assert.deepEqual(events, [], '预检失败不得 dispose / resetSession / apply')
  assert.deepEqual(store.writes, [], '失败切换不得持久化')
  assert.equal(controller.active?.active.profile.id, 'struct')
  assert.deepEqual(
    changes.map((environment) => environment?.active.profile.id ?? null),
    ['struct'],
    '不得发布 null（那会让所有 /api/* 短暂 503）',
  )
})

test('DRAFT_MODULE 指向不存在的文件：409 draft-module-missing，原因含路径', async () => {
  const { controller, events } = harness({
    preflight: draftPreflight({ DRAFT_MODULE: '/tmp/bio-p103-does-not-exist/draft_io.js' }),
  })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'draft-module-missing')
  assert.match(result.body.error.message, /找不到图纸解析组件文件/)
  assert.match(result.body.error.message, /bio-p103-does-not-exist/)
  assert.deepEqual(events, [])
})

test('DRAFT_MODULE 是相对路径：409 draft-module-unreadable（不猜工作目录）', async () => {
  const { controller, events } = harness({
    preflight: draftPreflight({ DRAFT_MODULE: 'draft-rs/pkg/draft_io.js' }),
  })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'draft-module-unreadable')
  assert.match(result.body.error.message, /必须使用绝对路径/)
  assert.deepEqual(events, [])
})

test('目标不含 CAD（struct）：预检放行，不要求 DRAFT_MODULE', async () => {
  const { controller, events } = harness({
    initialProfile: CAD_ONLY_PROFILE,
    initialReport: CAD_REPORT,
    preflight: draftPreflight({}),
  })
  const result = await controller.switchTo('struct')

  assert.equal(result.ok, true)
  assert.deepEqual(events, ['dispose', 'reset-session', 'apply:struct'])
})

test('目标含 CAD 且模块存在：预检放行，正常切换到 cad-only', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-p103-module-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const modulePath = join(dir, 'draft_io.js')
  writeFileSync(modulePath, '// draft-io stub\n')

  const { controller, events, preflightCalls, store } = harness({
    preflight: draftPreflight({ DRAFT_MODULE: modulePath }),
  })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, true)
  assert.deepEqual(events, ['dispose', 'reset-session', 'apply:cad-only'])
  assert.deepEqual(preflightCalls, ['cad-only'], '预检在切换前调用一次')
  assert.equal(store.read(), 'cad-only')
})

test('切到当前 profile（cad-only → cad-only）不触发预检：无需重新检查环境', async () => {
  const { controller, preflightCalls } = harness({
    initialProfile: CAD_ONLY_PROFILE,
    initialReport: CAD_REPORT,
    preflight: draftPreflight({}),
  })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.body.unchanged, true)
  assert.deepEqual(preflightCalls, [])
  assert.equal(controller.active?.active.profile.id, 'cad-only')
})

test('预检先于忙/确认保护：配置缺失时先告诉用户补 DRAFT_MODULE', async () => {
  const { controller, events } = harness({
    hasActiveDocument: () => true,
    isBusy: () => true,
    preflight: draftPreflight({}),
  })
  const result = await controller.switchTo('cad-only')

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'draft-module-missing')
  assert.deepEqual(events, [])
})

/* ── 插件开关：用同一 profile id 的过滤版本重建运行时 ─────────── */

/** 清单里的插件 id（按层顺序），用来断言"实际装配的是哪一个版本"。 */
function manifestIds(profile: BioProfile): string[] {
  return profile.layers.flatMap((layer) => layer.manifests.map((item) => item.id))
}

test('重建成功：同 profile id 的过滤版本真的 dispose/reset/apply，且不写 active-profile.json', async () => {
  const events: string[] = []
  const runtime = createRuntime(events, async (profile) => report(manifestIds(profile)))
  const { controller, store, changes } = harness({ events, runtime })
  const filtered = applyOverrides(STRUCT_PROFILE, ['bio-plugin-ai']).profile

  const result = await controller.reconfigure(filtered)

  assert.equal(result.ok, true)
  if (!result.ok) return
  // 顺序与切换专业相同；不能因为 id 相同就短路。
  assert.deepEqual(events, ['dispose', 'reset-session', 'apply:struct'])
  assert.deepEqual(store.writes, [], '插件开关不写 active-profile.json（专业没变）')
  assert.equal(result.body.unchanged, false)
  assert.equal(result.body.profile.id, 'struct')

  const active = controller.active
  assert.ok(active)
  assert.deepEqual(manifestIds(active.active.profile), manifestIds(filtered))
  assert.equal(active.active.capabilities.ai, false, '被禁用插件的能力不再发布')
  assert.equal(
    active.active.clientModules.some((module) => module.id === 'bio-plugin-ai'),
    false,
    '被禁用插件不下发客户端模块',
  )
  assert.equal(result.body.plugins.includes('bio-plugin-ai'), false)
  assert.deepEqual(
    changes.map((environment) => environment?.active.profile.id ?? null),
    ['struct', null, 'struct'],
    'onChange 必须看到 struct → null（重建中） → struct（过滤版）',
  )
})

test('重建：有打开文档且未 confirm → 409 profile-reconfigure-needs-confirm，不销毁任何服务', async () => {
  const { controller, events } = harness({ hasActiveDocument: () => true })
  const result = await controller.reconfigure(
    applyOverrides(STRUCT_PROFILE, ['bio-plugin-ai']).profile,
  )

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'profile-reconfigure-needs-confirm')
  assert.match(result.body.error.message, /关闭当前打开的项目/)
  assert.deepEqual(events, [], '保护必须在 dispose 之前拒绝')
  assert.equal(controller.active?.active.profile.id, 'struct')
})

test('重建：有进行中请求 → 409 profile-reconfigure-busy，不销毁', async () => {
  const { controller, events } = harness({ isBusy: () => true })
  const result = await controller.reconfigure(STRUCT_PROFILE)

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'profile-reconfigure-busy')
  assert.deepEqual(events, [])
})

test('重建使用独立的 isReconfigureBusy：只读 GET 在飞不阻塞插件开关，切换仍按 isBusy', async () => {
  const { controller, events } = harness({
    isBusy: () => true,
    isReconfigureBusy: () => false,
  })
  const rebuilt = await controller.reconfigure(STRUCT_PROFILE)
  assert.equal(rebuilt.ok, true, '重建只读 isReconfigureBusy 为 false，不应被只读请求拦住')
  assert.deepEqual(events.slice(0, 3), ['dispose', 'reset-session', 'apply:struct'])

  const switched = await controller.switchTo('cad-only')
  assert.equal(switched.ok, false)
  if (switched.ok) return
  assert.equal(switched.body.error.code, 'profile-switch-busy', 'profile 切换仍按 isBusy 判定')
})

test('重建：isReconfigureBusy 为 true 时仍 409，解耦不等于放松真正的忙碌保护', async () => {
  const { controller, events } = harness({
    isBusy: () => false,
    isReconfigureBusy: () => true,
  })
  const result = await controller.reconfigure(STRUCT_PROFILE)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'profile-reconfigure-busy')
  assert.deepEqual(events, [])
})

test('重建失败：回滚到**变更前实际 profile**（过滤版），不会复活已禁用插件', async () => {
  const initial = applyOverrides(STRUCT_PROFILE, ['bio-plugin-ai']).profile
  const target = applyOverrides(STRUCT_PROFILE, ['bio-plugin-ai', 'bio-plugin-files']).profile
  const events: string[] = []
  const runtime = createRuntime(events, async (profile) => {
    if (!manifestIds(profile).includes('bio-plugin-files')) {
      throw new Error('files 插件构造失败')
    }
    return report(manifestIds(profile))
  })
  const { controller, store } = harness({
    events,
    runtime,
    initialProfile: initial,
    initialReport: report(manifestIds(initial)),
  })

  const result = await controller.reconfigure(target)

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 500)
  assert.equal(result.body.error.code, 'profile-switch-failed')
  assert.match(result.body.error.message, /重建 struct 的插件环境失败/)
  assert.match(result.body.error.message, /已回滚到原 profile/)
  assert.deepEqual(events, [
    'dispose',
    'reset-session',
    'apply:struct',
    'dispose',
    'apply:struct',
  ])
  const active = controller.active
  assert.ok(active)
  assert.deepEqual(
    manifestIds(active.active.profile),
    manifestIds(initial),
    '回滚目标是变更前的过滤版本，不是基础 profile',
  )
  assert.equal(active.active.capabilities.ai, false, '回滚后 AI 仍应禁用')
  assert.deepEqual(store.writes, [], '失败的重建不写 active-profile.json')
})

test('重建：串行保护——进行中再来一次 → 409 profile-reconfigure-in-progress', async () => {
  const events: string[] = []
  let releaseDispose: (() => void) | undefined
  const disposeGate = new Promise<void>((resolve) => {
    releaseDispose = resolve
  })
  const runtime = createRuntime(
    events,
    async (profile) => report(manifestIds(profile)),
    async () => await disposeGate,
  )
  const { controller } = harness({ events, runtime })

  const first = controller.reconfigure(applyOverrides(STRUCT_PROFILE, ['bio-plugin-ai']).profile)
  await Promise.resolve()
  const second = await controller.reconfigure(
    applyOverrides(STRUCT_PROFILE, ['bio-plugin-files']).profile,
  )
  assert.equal(second.ok, false)
  if (!second.ok) {
    assert.equal(second.status, 409)
    assert.equal(second.body.error.code, 'profile-reconfigure-in-progress')
  }
  releaseDispose?.()
  assert.equal((await first).ok, true)
})

test('重建复用预检：重新启用 CAD 但 DRAFT_MODULE 缺失 → 409，不 dispose', async () => {
  const { controller, events } = harness({ preflight: draftPreflight({}) })
  const result = await controller.reconfigure(CAD_ONLY_PROFILE)

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'draft-module-missing')
  assert.deepEqual(events, [])
})

test('切换专业按目标 profile 的插件开关过滤：切回被禁用插件的 profile 时不会复活', async () => {
  const resolveProfile = (profile: BioProfile): BioProfile =>
    applyOverrides(
      profile,
      profile.id === 'struct' ? ['bio-plugin-ai'] : [],
    ).profile
  const events: string[] = []
  const runtime = createRuntime(events, async (profile) => report(manifestIds(profile)))
  const { controller, store } = harness({
    events,
    runtime,
    initialProfile: CAD_ONLY_PROFILE,
    initialReport: CAD_REPORT,
    resolveProfile,
  })

  const result = await controller.switchTo('struct')

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.body.profile.id, 'struct')
  assert.deepEqual(
    result.body.clientModules.map((module) => module.id),
    [
      'bio-plugin-command',
      'bio-plugin-viewport',
      'bio-plugin-struct-workbench',
      'bio-plugin-struct',
      'bio-plugin-steel-design',
      'bio-plugin-concrete-design',
      'bio-plugin-aluminum-design',
      'bio-plugin-timber-design',
      'bio-plugin-struct-drawings',
      'bio-plugin-struct-material-takeoff',
      'bio-plugin-struct-quantity-takeoff',
      'bio-plugin-files',
    ],
  )
  const active = controller.active
  assert.ok(active)
  assert.deepEqual(manifestIds(active.active.profile), manifestIds(resolveProfile(STRUCT_PROFILE)))
  assert.equal(active.active.capabilities.ai, false)
  assert.equal(store.read(), 'struct', '切换仍持久化专业选择')
})

test('resolveStartupProfile: 精简安装仅有 modeling 时，无显式环境/持久化也优雅默认启动 modeling', () => {
  const store = memoryStore()
  const chosen = resolveStartupProfile({
    store,
    profiles: [MODELING_PROFILE],
  })
  assert.equal(chosen.source, 'default')
  assert.equal(chosen.profile.id, 'modeling')
})
