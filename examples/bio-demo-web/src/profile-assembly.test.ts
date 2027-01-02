/**
 * 装配层测试：**demo 的 struct profile 真的装出"提取 + 编排"两件事**。
 *
 * 旧插件收窄为"图纸提取"后最容易漏掉的回归是：装配清单还装着它，
 * 但它的服务面或依赖在改写中坏了——单包测试（自己 `host.use`）发现不了，
 * 因为它们不经过 profile 的清单、能力声明与装载顺序。
 *
 * 这里走的是 server.ts 的同一条路：
 *
 * ```
 * STRUCT_PROFILE → installLoader → createProfileRuntime.apply → ctx.struct / ctx.structAnalysis
 * ```
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { BioProfile } from '@building-in-one/bio-core'
import { createMemoryBackend, createDraftService } from '@building-in-one/bio-draft'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'
import { createHost, createProfileRuntime, installLoader } from '@building-in-one/bio-host'
// 只为把插件的 `declare module 'cordis'` 带进本文件作用域（`import type` 运行时被擦除）：
// `ctx.struct` 来自旧插件，`ctx.structAnalysis` 来自工作台，`ctx.viewport3d`
// 来自 Phase 6 的视口薄插件。
import type { StructService } from '@building-in-one/bio-plugin-struct'
import type {} from '@building-in-one/bio-plugin-struct-workbench'
import type {} from '@building-in-one/bio-plugin-viewport'

import { applyOverrides } from './plugin-overrides.ts'
import { ARCH_SCHEME_PROFILE, CAD_ONLY_PROFILE, STRUCT_PROFILE } from './profiles.ts'
import { capabilitiesOf } from './profile-switch.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
/** 清单里的相对入口（`./src/femrs-plugin.ts`）与包名都按 app 根解析，与 server.ts 一致。 */
const APP_ROOT = resolve(HERE, '..')

/** 一张最小结构平面图：一根梁、一根柱。 */
const ENTITIES: DraftEntity[] = [
  { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 6, 0] },
  { kind: 'circle', rawType: 'CIRCLE', layer: '柱', points: [0, 0, 0.2] },
]

/**
 * 造一个 draft-io 的最小替身，满足 CAD 插件**构造期**的唯一一次内核读取。
 *
 * CAD 插件在构造器里读 `version()`（写进工具描述），所以只给不存在的路径会在
 * 装配期就失败。真实 wasm 是构建物、不入库；替身只在构造期被问一次版本，
 * 本测试不读图——`read_drawing` 被调用即抛错，保证它不会把问题藏起来。
 */
function createDraftStub(): { readonly modulePath: string; readonly cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'bio-profile-assembly-'))
  const modulePath = join(dir, 'draft_io.js')
  writeFileSync(
    modulePath,
    [
      '// profile-assembly.test.ts 的最小替身，不是真实 wasm 产物。',
      'module.exports = {',
      "  version: () => 'stub-draft-io',",
      "  read_drawing() { throw new Error('profile-assembly 测试不读真实图纸') },",
      "  write_dxf() { throw new Error('profile-assembly 测试不写真实图纸') },",
      '}',
    ].join('\n'),
  )
  return { modulePath, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/**
 * 把 profile 里两个 wasm 内核的路径换成本测试可用的值。
 *
 * 只替换路径、不改清单结构：
 *  - CAD 的构造器会读一次 `version()`，因此给一个最小替身（见上）；
 *  - femrs 的加载器是**纯惰性**的（构造期只保存路径），给占位路径即可，
 *    本测试不求解。
 */
function withTestKernels(profile: BioProfile, draftModule: string): BioProfile {
  return {
    ...profile,
    layers: profile.layers.map((layer) => ({
      ...layer,
      manifests: layer.manifests.map((manifest) => {
        const config =
          manifest.id === 'bio-plugin-cad'
            ? { draftModule }
            : manifest.id === 'bio-plugin-struct-solver-femrs'
              ? { femrsModule: '/nonexistent/femrs.js' }
              : undefined
        if (config === undefined) return manifest
        return { ...manifest, config: { ...(manifest.config ?? {}), ...config } }
      }),
    })),
  }
}

test('装配：struct profile 装出可用的 ctx.struct.extract 与 ctx.structAnalysis', async () => {
  const host = createHost()
  await host.start()
  installLoader(host, { root: APP_ROOT })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const runtime = createProfileRuntime(host, { root: APP_ROOT })

  const draftStub = createDraftStub()
  try {
    const report = await runtime.apply(withTestKernels(STRUCT_PROFILE, draftStub.modulePath))
    assert.deepEqual(report.failed, [], 'profile 的清单应全部装配成功（失败要写明原因）')
    const applied = report.applied.map((entry) => entry.pluginId)
    // 按 layers 顺序钉住完整清单（不是"包含即可"）：ADR-0070 M2 起 struct
    // 装配命令运行时，位置与 `modeling` 一致（AI → 命令 → 视口 → 专业层）。
    assert.deepEqual(applied, [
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
    for (const id of [
      'bio-plugin-viewport',
      'bio-plugin-struct',
      'bio-plugin-struct-workbench',
      'bio-plugin-library-cn',
      'bio-plugin-struct-solver-femrs',
      'bio-plugin-norm-cn',
      'bio-plugin-norm-cn-combinations',
      'bio-plugin-steel-design',
      'bio-plugin-concrete-design',
      'bio-plugin-aluminum-design',
      'bio-plugin-timber-design',
    ]) {
      assert.ok(applied.includes(id), `${id} 应已装配；实际：${applied.join(', ')}`)
    }
    // Phase 6：薄插件的服务槽位真的装着（不是只出现在清单里）。
    assert.equal(typeof host.ctx.viewport3d.createHost, 'function', 'ctx.viewport3d 应可用')
    assert.equal(host.ctx.viewport3d.capability, 'viewport3d')
    assert.equal(
      host.ctx.structLibraries.has('gb-cn', 'material'),
      true,
      '默认 struct profile 应登记 GB 常用材料库',
    )
    assert.ok(host.ctx.steelDesign !== undefined, '钢结构设计服务应已装配（ctx.steelDesign）')
    assert.ok(host.ctx.concreteDesign !== undefined, '混凝土设计服务应已装配（ctx.concreteDesign）')
    assert.ok(host.ctx.aluminumDesign !== undefined, '铝合金设计服务应已装配（ctx.aluminumDesign）')
    assert.ok(host.ctx.timberDesign !== undefined, '木结构设计服务应已装配（ctx.timberDesign）')
    assert.equal(
      report.applied.some((entry) => entry.pluginId === 'bio-plugin-steel-design'),
      true,
      '钢结构设计插件应在 struct profile 里',
    )
    assert.equal(
      report.applied.some((entry) => entry.pluginId === 'bio-plugin-concrete-design'),
      true,
      '混凝土设计插件应在 struct profile 里',
    )
    assert.equal(
      report.applied.some((entry) => entry.pluginId === 'bio-plugin-aluminum-design'),
      true,
      '铝合金设计插件应在 struct profile 里',
    )
    assert.equal(
      report.applied.some((entry) => entry.pluginId === 'bio-plugin-timber-design'),
      true,
      '木结构设计插件应在 struct profile 里',
    )
    // struct 不装 CAD：没有插件、没有能力、也没有"缺 bio-plugin-cad"的降级噪声。
    assert.equal(applied.includes('bio-plugin-cad'), false, 'struct 不应装配 CAD 插件')
    assert.deepEqual(report.degraded, [], '故意不装 CAD 不应被报成降级')
    assert.deepEqual(capabilitiesOf(report), {
      cad: false,
      cad3d: false,
      struct: true,
      structAnalysis: true,
      ai: true,
      viewport3d: true,
      normCn: true,
    })

    // 提取：不是"方法存在"，而是真的能提取一次（定义引用齐全）。
    const struct: StructService = host.ctx.struct
    assert.equal(typeof struct.extract, 'function', 'ctx.struct.extract 仍可用')
    const document: DraftDocument = await createDraftService(
      createMemoryBackend({ entities: ENTITIES }),
    ).open(new Uint8Array([1]))
    const result = struct.extract(document)
    assert.equal(result.members.length, 2)
    assert.deepEqual(result.notes, [], '插件给出了截面/材料引用，不应有"缺定义"说明')
    assert.deepEqual(
      result.members.map((member) => member.id),
      [4, 5],
      '装配后仍从定义之后的 id 开始发号',
    )

    // 编排：工作台的入口也要在同一个 profile 里可用（提取之后要走它派生/求解）。
    assert.equal(typeof host.ctx.structAnalysis.open, 'function', 'ctx.structAnalysis.open 应可用')
    assert.equal(typeof host.ctx.structAnalysis.run, 'function', 'ctx.structAnalysis.run 应可用')
  } finally {
    await runtime.dispose()
    await host.stop()
    draftStub.cleanup()
  }
})

test('装配：cad-only 仍然装出 CAD（不因 struct 去 CAD 而回退）', async () => {
  const host = createHost()
  await host.start()
  installLoader(host, { root: APP_ROOT })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const runtime = createProfileRuntime(host, { root: APP_ROOT })

  const draftStub = createDraftStub()
  try {
    const report = await runtime.apply(withTestKernels(CAD_ONLY_PROFILE, draftStub.modulePath))
    assert.deepEqual(report.failed, [], 'cad-only 的清单应全部装配成功')
    const applied = report.applied.map((entry) => entry.pluginId)
    assert.deepEqual(applied.toSorted(), [
      'bio-plugin-ai',
      'bio-plugin-cad',
      'bio-plugin-command',
      'bio-plugin-files',
      'bio-plugin-speech',
    ])
    assert.deepEqual(capabilitiesOf(report), {
      cad: true,
      cad3d: false,
      struct: false,
      structAnalysis: false,
      ai: true,
      viewport3d: false,
      normCn: false,
      // 二维图纸不需要三维视口：cad-only 不装薄插件。
    })
    // 能力不是只看清单：CAD 服务真的装着（构造器已经读过一次 draft-io 版本）。
    assert.equal(typeof host.ctx.cad.open, 'function')
    assert.equal(host.ctx.cad.version, 'stub-draft-io')
  } finally {
    await runtime.dispose()
    await host.stop()
    draftStub.cleanup()
  }
})

test('装配：arch-scheme 装 AI + 命令运行时 + 三维视口 + 三维 CAD + 日照/场地/指标/体块 addon（不需要 DRAFT 模块）', async () => {
  const host = createHost()
  await host.start()
  installLoader(host, { root: APP_ROOT })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const runtime = createProfileRuntime(host, { root: APP_ROOT })

  try {
    // 故意**不**注入 DRAFT 替身：arch-scheme 的预检必须不要求 2D 内核。
    const report = await runtime.apply(ARCH_SCHEME_PROFILE)
    assert.deepEqual(report.failed, [], 'arch-scheme 的清单应全部装配成功')
    assert.deepEqual(
      report.applied.map((entry) => entry.pluginId),
      [
        'bio-plugin-ai',
        'bio-plugin-speech',
        'bio-plugin-command',
        'bio-plugin-viewport',
        'bio-plugin-cad3d',
        // ADR-0064 M1：日照 addon 作为第五层装配（服务端入口是最小插件）。
        'bio-plugin-sunlight',
        // ADR-0065 M0：场地 addon 作为第六层装配（服务端入口同样是最小插件）。
        'bio-plugin-site',
        // ADR-0067 M1：指标 addon 作为第七层装配（服务端入口同样是最小插件）。
        'bio-plugin-metrics',
        // ADR-0066 M1：体块 addon 作为第八层装配（服务端入口同样是最小插件）。
        'bio-plugin-arch-mass',
      ],
      '建筑方案 = AI + 命令 + 三维视口 + 三维 CAD + 日照/场地/指标/体块 addon，按 layers 顺序装配；不能混入 struct / CAD',
    )
    assert.deepEqual(report.degraded, [])
    assert.deepEqual(capabilitiesOf(report), {
      cad: false,
      cad3d: true,
      struct: false,
      structAnalysis: false,
      ai: true,
      viewport3d: true,
      normCn: false,
    })
    // 服务端入口是最小插件：不注册 ctx.cad3d、也不要求内核已加载。
    assert.equal(host.ctx.cad, undefined)
    assert.equal(host.ctx.struct, undefined)
  } finally {
    await runtime.dispose()
    await host.stop()
  }
})

test('装配：禁用视口薄插件不破坏 struct（库直连回退），viewport3d 能力如实为 false', async () => {
  const host = createHost()
  await host.start()
  installLoader(host, { root: APP_ROOT })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const runtime = createProfileRuntime(host, { root: APP_ROOT })
  const draftStub = createDraftStub()

  try {
    const disabled = applyOverrides(STRUCT_PROFILE, ['bio-plugin-viewport'])
    assert.deepEqual(disabled.warnings, [], '禁用视口薄插件是允许的，不应产生"缺依赖"警告')

    const report = await runtime.apply(withTestKernels(disabled.profile, draftStub.modulePath))
    assert.deepEqual(report.failed, [], '禁用可选薄插件不能让整个 profile 装配失败')
    const applied = report.applied.map((entry) => entry.pluginId)
    assert.equal(applied.includes('bio-plugin-viewport'), false, '被禁用的插件不应装配')
    assert.ok(applied.includes('bio-plugin-struct'), '结构插件仍应装配')
    assert.equal(host.ctx.get('viewport3d'), undefined, '禁用后没有 ctx.viewport3d 服务')
    assert.deepEqual(capabilitiesOf(report), {
      cad: false,
      cad3d: false,
      struct: true,
      structAnalysis: true,
      ai: true,
      viewport3d: false,
      normCn: true,
    })
    // 回退不是"少一个插件但什么都不能用"：结构提取与编排服务照常可用。
    assert.equal(typeof host.ctx.struct.extract, 'function')
    assert.equal(typeof host.ctx.structAnalysis.run, 'function')
  } finally {
    await runtime.dispose()
    await host.stop()
    draftStub.cleanup()
  }
})
