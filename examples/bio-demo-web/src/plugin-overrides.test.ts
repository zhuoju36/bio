/**
 * `src/plugin-overrides.ts` 的契约测试。
 *
 * 钉住的是**决策点**，不是行覆盖：
 *
 *  - 持久化文件缺失/坏 JSON/未知版本/畸形字段 → 空覆盖 + warning，不阻塞启动；
 *  - 原子写：内容可读、目录里不残留临时文件；写失败抛可操作错误；
 *  - 禁用集合按 profile id 隔离，未知 id 被过滤（避免拼写错误永久残留）；
 *  - `requires` 闭包：直接/传递依赖都级联；`recommends` 不级联；
 *  - 不允许把最后一个插件禁用（含"级联到最后一个"）；
 *  - 启用时依赖仍禁用 → 冲突列表（不自动启用）；
 *  - `applyOverrides` 只过滤 manifests、保留层顺序、去掉空层；
 *  - 启动规范化：文件里的不闭合/全禁用集合被补全或忽略，并给 warning。
 *
 * 真实 HTTP/重启语义由 `docs/ui-mockups/real/p154-acceptance.mjs` 覆盖。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { BioProfile, PluginManifest } from '@building-in-one/bio-core'
import type { ApplyReport } from '@building-in-one/bio-host'

import {
  EMPTY_PLUGIN_OVERRIDES,
  PLUGIN_OVERRIDES_FILE,
  applyOverrides,
  cascadeDisable,
  closeDisabled,
  disabledIdsForProfile,
  enableConflicts,
  normalizeOverrides,
  pluginList,
  profilePluginIds,
  readPluginOverrides,
  setDisabled,
  writePluginOverrides,
} from './plugin-overrides.ts'
import type { PluginOverrides } from './plugin-overrides.ts'
import { STRUCT_PROFILE } from './profiles.ts'

/** 最小清单；`requires` 只在给出时写，避免 exactOptionalPropertyTypes 噪声。 */
function manifest(
  id: string,
  options: {
    readonly requires?: readonly string[]
    readonly recommends?: readonly string[]
    readonly provides?: readonly string[]
    readonly capabilities?: readonly string[]
    readonly client?: string
    readonly name?: string
  } = {},
): PluginManifest {
  return {
    id,
    entry: `./fake/${id}.js`,
    name: options.name ?? id,
    trustLevel: 'official',
    ...(options.requires === undefined ? {} : { requires: options.requires }),
    ...(options.recommends === undefined ? {} : { recommends: options.recommends }),
    ...(options.provides === undefined ? {} : { provides: options.provides }),
    ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
    ...(options.client === undefined ? {} : { client: options.client }),
  }
}

/**
 * 依赖图：
 *
 * ```
 * root
 *  ├─ mid   (requires root)
 *  │   └─ leaf (requires mid)
 *  ├─ soft  (recommends root)
 *  └─ solo
 * ```
 */
function graphProfile(): BioProfile {
  return {
    id: 'graph',
    name: '依赖图',
    layers: [
      {
        layerId: 'bundle-a',
        manifests: [
          manifest('root', {
            provides: ['rootService'],
            capabilities: ['root.cap'],
            client: './client/index.js',
          }),
          manifest('mid', { requires: ['root'] }),
          manifest('leaf', { requires: ['mid'] }),
        ],
      },
      {
        layerId: 'bundle-b',
        manifests: [manifest('soft', { recommends: ['root'] }), manifest('solo')],
      },
    ],
  }
}

function tempDataDir(): { readonly dir: string; readonly cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-overrides-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function report(): ApplyReport {
  return { applied: [], failed: [], degraded: [], disabled: [] }
}

test('读不到文件：返回空覆盖，不抛异常（正常启动路径）', () => {
  const { dir, cleanup } = tempDataDir()
  try {
    const warnings: string[] = []
    const overrides = readPluginOverrides(dir, { warn: (message) => warnings.push(message) })
    assert.deepEqual(overrides, EMPTY_PLUGIN_OVERRIDES)
    assert.deepEqual(warnings, [], '缺文件不是错误，不应 warning')
  } finally {
    cleanup()
  }
})

test('坏 JSON / 未知版本 / 畸形字段：空覆盖 + 可操作 warning，不抛异常', () => {
  const { dir, cleanup } = tempDataDir()
  try {
    const cases: readonly { readonly body: string; readonly match: RegExp }[] = [
      { body: '{oops', match: /不是合法 JSON/ },
      { body: '[]', match: /顶层必须是 JSON 对象/ },
      { body: JSON.stringify({ version: 99, profiles: {} }), match: /只认识 1/ },
      { body: JSON.stringify({ version: 1 }), match: /缺少 profiles/ },
      { body: JSON.stringify({ version: 1, profiles: [] }), match: /缺少 profiles/ },
    ]
    for (const item of cases) {
      writeFileSync(join(dir, PLUGIN_OVERRIDES_FILE), item.body, 'utf8')
      const warnings: string[] = []
      const overrides = readPluginOverrides(dir, { warn: (message) => warnings.push(message) })
      assert.deepEqual(overrides.profiles, {}, item.body)
      assert.ok(
        warnings.some((message) => item.match.test(message)),
        `${item.body} 应给出匹配 ${item.match} 的 warning，实际：${warnings.join(' | ')}`,
      )
    }
  } finally {
    cleanup()
  }
})

test('读取：非字符串/空 id 丢弃，重复 id 去重，profile 之间互不影响', () => {
  const { dir, cleanup } = tempDataDir()
  try {
    writeFileSync(
      join(dir, PLUGIN_OVERRIDES_FILE),
      JSON.stringify({
        version: 1,
        profiles: {
          struct: ['a', 'a', '  ', 7, null, 'b'],
          'cad-only': ['a'],
          '': ['x'],
        },
      }),
      'utf8',
    )
    const warnings: string[] = []
    const overrides = readPluginOverrides(dir, { warn: (message) => warnings.push(message) })
    assert.deepEqual(disabledIdsForProfile(overrides, 'struct'), ['a', 'b'])
    assert.deepEqual(disabledIdsForProfile(overrides, 'cad-only'), ['a'])
    assert.deepEqual(disabledIdsForProfile(overrides, 'arch-scheme'), [])
    assert.ok(warnings.some((message) => message.includes('非字符串')), '应报告被丢弃的畸形 id')
    assert.ok(warnings.some((message) => message.includes('空的 profile id')), '应报告空 profile id')
  } finally {
    cleanup()
  }
})

test('写入是原子写：内容可回读、目录里不残留临时文件、profile 键排序稳定', () => {
  const { dir, cleanup } = tempDataDir()
  try {
    writePluginOverrides(dir, {
      version: 1,
      profiles: { struct: ['bio-plugin-ai'], 'cad-only': ['bio-plugin-cad'] },
    })
    const text = readFileSync(join(dir, PLUGIN_OVERRIDES_FILE), 'utf8')
    assert.match(text, /"version": 1/)
    // 键排序：cad-only 在 struct 前面。
    assert.ok(text.indexOf('"cad-only"') < text.indexOf('"struct"'))
    assert.deepEqual(
      readdirSync(dir).filter((name) => name.endsWith('.tmp')),
      [],
      '不能残留临时文件',
    )
    const overrides = readPluginOverrides(dir)
    assert.deepEqual(overrides.profiles, {
      'cad-only': ['bio-plugin-cad'],
      struct: ['bio-plugin-ai'],
    })
  } finally {
    cleanup()
  }
})

test('写入失败：抛可操作错误（数据目录不可创建）', () => {
  const { dir, cleanup } = tempDataDir()
  try {
    const asFile = join(dir, 'not-a-directory')
    writeFileSync(asFile, 'x', 'utf8')
    assert.throws(
      () => writePluginOverrides(asFile, EMPTY_PLUGIN_OVERRIDES),
      /插件开关没有保存.*可写/,
    )
  } finally {
    cleanup()
  }
})

test('setDisabled：规范化/去重/过滤未知 id，其它 profile 条目原样保留', () => {
  const profile = graphProfile()
  const before: PluginOverrides = {
    version: 1,
    profiles: { other: ['x'] },
  }
  const result = setDisabled(before, profile, ['leaf', 'unknown', 'root', 'leaf', '  '])
  assert.deepEqual(result.disabled, ['root', 'leaf'], '按清单顺序去重')
  assert.deepEqual(result.overrides.profiles['graph'], ['root', 'leaf'])
  assert.deepEqual(result.overrides.profiles['other'], ['x'], '其它 profile 不被串改')
  assert.ok(result.warnings.some((message) => message.includes('unknown')))
  assert.equal(before.profiles['graph'], undefined, '不修改入参')
})

test('applyOverrides：只过滤 manifests，层顺序不变，整层被过滤空时去掉该层', () => {
  const profile = graphProfile()
  const applied = applyOverrides(profile, ['mid', 'leaf'])
  assert.deepEqual(
    applied.profile.layers.map((layer) => layer.layerId),
    ['bundle-a', 'bundle-b'],
  )
  assert.deepEqual(
    applied.profile.layers[0]?.manifests.map((item) => item.id),
    ['root'],
  )
  assert.deepEqual(
    applied.profile.layers[1]?.manifests.map((item) => item.id),
    ['soft', 'solo'],
  )
  assert.deepEqual(applied.disabled, ['mid', 'leaf'])
  assert.deepEqual(applied.warnings, [])
  assert.deepEqual(
    profile.layers[0]?.manifests.map((item) => item.id),
    ['root', 'mid', 'leaf'],
    '不修改入参 profile',
  )
})

test('applyOverrides：某一个层被全部禁用后该层消失（避免空 bundle 层）', () => {
  const applied = applyOverrides(graphProfile(), ['soft', 'solo'])
  assert.deepEqual(
    applied.profile.layers.map((layer) => layer.layerId),
    ['bundle-a'],
  )
})

test('applyOverrides：全部禁用时给出 warning（运行时装配会失败）', () => {
  const applied = applyOverrides(graphProfile(), ['root', 'mid', 'leaf', 'soft', 'solo'])
  assert.deepEqual(applied.profile.layers, [])
  assert.ok(applied.warnings.some((message) => message.includes('全部被禁用')))
})

test('applyOverrides：未知 id 被丢弃并 warning（不让拼写错误留下幽灵插件）', () => {
  const applied = applyOverrides(graphProfile(), ['root', 'bio-plugin-typo'])
  assert.deepEqual(applied.disabled, ['root'])
  assert.ok(applied.warnings.some((message) => message.includes('bio-plugin-typo')))
})

test('closeDisabled：直接与传递 requires 都补全；recommends 不级联', () => {
  const profile = graphProfile()
  const direct = closeDisabled(profile, ['root'])
  assert.deepEqual(direct.disabled, ['root', 'mid', 'leaf'])
  assert.deepEqual(direct.added, ['mid', 'leaf'])

  const deep = closeDisabled(profile, ['mid'])
  assert.deepEqual(deep.disabled, ['mid', 'leaf'], '只向后代传播')

  const soft = closeDisabled(profile, ['root', 'mid', 'leaf'])
  assert.deepEqual(soft.disabled, ['root', 'mid', 'leaf'], 'soft 走 recommends，不级联')
})

test('cascadeDisable：目标 + 传递依赖，dependents 给名字（确认提示要展示）', () => {
  const result = cascadeDisable(graphProfile(), [], 'root')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.disabled, ['root', 'mid', 'leaf'])
  assert.deepEqual(result.dependents, [
    { id: 'mid', name: 'mid' },
    { id: 'leaf', name: 'leaf' },
  ])
})

test('cascadeDisable：未知插件拒绝，不产生任何变更', () => {
  const result = cascadeDisable(graphProfile(), [], 'nope')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'plugin-unknown')
  assert.match(result.message, /没有插件「nope」/)
  assert.match(result.message, /root \/ mid \/ leaf \/ soft \/ solo/)
})

test('cascadeDisable：禁用最后一个启用插件被拒绝（直接）', () => {
  const profile = graphProfile()
  const almost = ['root', 'mid', 'leaf', 'soft']
  const result = cascadeDisable(profile, almost, 'solo')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'last-plugin')
  assert.match(result.message, /至少保留一个启用插件/)
})

test('cascadeDisable：级联会禁用最后一个启用插件时同样拒绝', () => {
  // 只剩 root 与依赖它的 mid/leaf 启用；禁用 root 会级联到全部。
  const profile: BioProfile = {
    id: 'chain',
    name: '链',
    layers: [
      {
        layerId: 'b',
        manifests: [manifest('root'), manifest('mid', { requires: ['root'] })],
      },
    ],
  }
  const result = cascadeDisable(profile, [], 'root')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'last-plugin')
  assert.match(result.message, /会同时禁用：mid/)
})

test('cascadeDisable：已禁用 → 幂等成功，不报错、不重复级联', () => {
  const result = cascadeDisable(graphProfile(), ['root', 'mid', 'leaf'], 'root')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.disabled, ['root', 'mid', 'leaf'])
  assert.deepEqual(result.dependents, [])
})

test('enableConflicts：依赖仍被禁用时列出来；只报直接 requires', () => {
  const profile = graphProfile()
  const leafConflict = enableConflicts(profile, ['root', 'mid'], 'leaf')
  assert.deepEqual(leafConflict, [{ id: 'mid', name: 'mid' }])
  assert.deepEqual(enableConflicts(profile, ['root'], 'mid'), [{ id: 'root', name: 'root' }])
  assert.deepEqual(enableConflicts(profile, [], 'mid'), [])
  assert.deepEqual(enableConflicts(profile, [], 'nope'), [], '未知 id 由服务端先拒绝')
})

test('pluginList：按清单层顺序，类型/依赖/开关状态来自清单', () => {
  const entries = pluginList(graphProfile(), ['mid'])
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ['root', 'mid', 'leaf', 'soft', 'solo'],
  )
  const root = entries.find((entry) => entry.id === 'root')
  assert.ok(root)
  assert.equal(root.name, 'root')
  assert.equal(root.entry, './fake/root.js')
  assert.equal(root.trustLevel, 'official')
  assert.equal(root.client, true)
  assert.equal(root.server, true)
  assert.equal(root.enabled, true)
  assert.deepEqual(root.provides, ['rootService'])
  assert.deepEqual(root.requires, [])

  const mid = entries.find((entry) => entry.id === 'mid')
  assert.equal(mid?.enabled, false)
  assert.deepEqual(mid?.requires, ['root'])

  const solo = entries.find((entry) => entry.id === 'solo')
  assert.equal(solo?.client, false)
  assert.equal(solo?.server, false, '没有声明服务端贡献面也没有客户端模块')
})

test('pluginList：真实 profile 的类型列口径（服务端 / 客户端 / 两者）', () => {
  const entries = pluginList(STRUCT_PROFILE, [])
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  assert.equal(byId.get('bio-plugin-files')?.client, true)
  assert.equal(byId.get('bio-plugin-files')?.server, false, '纯客户端面板插件')
  assert.equal(byId.get('bio-plugin-struct-solver-femrs')?.client, false)
  assert.equal(byId.get('bio-plugin-struct-solver-femrs')?.server, true)
  assert.equal(byId.get('bio-plugin-struct-workbench')?.client, true)
  assert.equal(byId.get('bio-plugin-struct-workbench')?.server, true)
})

test('pluginList：装配报告的失败/降级写进 note，并覆盖 enabled', () => {
  const entries = pluginList(graphProfile(), [], {
    applied: [],
    failed: [{ id: 'root', reason: '构造失败' }],
    degraded: [{ id: 'soft', missing: ['root'] }],
    disabled: [],
  })
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  assert.equal(byId.get('root')?.enabled, false)
  assert.match(byId.get('root')?.note ?? '', /装配失败：构造失败/)
  assert.equal(byId.get('soft')?.enabled, true)
  assert.match(byId.get('soft')?.note ?? '', /降级装配：缺 root/)
  assert.equal(byId.get('solo')?.note, undefined)
})

test('profilePluginIds：同 id 后层覆盖，位置保持第一次出现', () => {
  const profile: BioProfile = {
    id: 'dup',
    name: '重复',
    layers: [
      { layerId: 'a', manifests: [manifest('x'), manifest('y')] },
      { layerId: 'b', manifests: [manifest('x', { name: '新版 x' }), manifest('z')] },
    ],
  }
  assert.deepEqual(profilePluginIds(profile), ['x', 'y', 'z'])
  assert.deepEqual(pluginList(profile, []).map((entry) => entry.name), ['新版 x', 'y', 'z'])
})

test('normalizeOverrides：补全缺失的级联依赖并 warning（不写盘）', () => {
  const result = normalizeOverrides(
    { version: 1, profiles: { graph: ['root'] } },
    [graphProfile()],
  )
  assert.deepEqual(result.overrides.profiles['graph'], ['root', 'mid', 'leaf'])
  assert.ok(result.warnings.some((message) => message.includes('自动补全')))
})

test('normalizeOverrides：全部被禁用 → 忽略该 profile 的列表（保持可启动）', () => {
  const result = normalizeOverrides(
    {
      version: 1,
      profiles: { graph: ['root', 'mid', 'leaf', 'soft', 'solo'] },
    },
    [graphProfile()],
  )
  assert.deepEqual(result.overrides.profiles['graph'], [])
  assert.ok(result.warnings.some((message) => message.includes('已忽略该列表')))
})

test('normalizeOverrides：未知 profile 只 warning，不删除（profile 回来后仍生效）', () => {
  const result = normalizeOverrides(
    { version: 1, profiles: { removed: ['x'], graph: ['solo'] } },
    [graphProfile()],
  )
  assert.ok(result.warnings.some((message) => message.includes('removed')))
  assert.deepEqual(result.overrides.profiles['removed'], ['x'])
  assert.deepEqual(result.overrides.profiles['graph'], ['solo'])
})

test('report 型输入不抛异常：畸形报告字段不影响清单构造', () => {
  // 运行时报告是本模块的输入边界：缺字段/空数组都必须能读。
  const entries = pluginList(graphProfile(), [], report())
  assert.equal(entries.length, 5)
})
