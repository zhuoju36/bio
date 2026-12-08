/**
 * R5：原生 sidecar 的块/组/用户字符串/不透明用户数据 → ArchDocument。
 *
 * 夹具用 sidecar 自己的 `--write-doc` 现场生成（不依赖 Python rhino3dm，也不把
 * 二进制文件入库）。没有构建 sidecar 时整组 skip；构造/读回都在同一条链上，
 * 顺便验证“写出的 3dm 能被自己的读取路径完整还原”。
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { import3dmFromPath } from './import.ts'
import { native3dmBinaryCandidates, resolveNative3dmBinary } from './sidecar.ts'

const resolution = resolveNative3dmBinary({ pathValue: '', envValue: '' })
// 兜底候选必须**按存在性**筛，不能无条件取第一个：`find(() => true)` 会让 binary
// 永远有值，于是 `skip` 永远为 false，没有构建 sidecar 的环境（CI）会在 before 里
// spawn 一个不存在的路径，报成 `sidecar --write-doc 失败：undefined`。
const binary =
  resolution.ok && resolution.binPath !== undefined
    ? resolution.binPath
    : native3dmBinaryCandidates({ pathValue: '', envValue: '' })
        .map((candidate) => candidate.path)
        .find((candidatePath) => existsSync(candidatePath))
const skip = binary === undefined ? '没有构建 tools/3dm-sidecar（3dm-sidecar）' : false

/** 一份最小 bio-arch 文档：块/嵌套实例/组/用户字符串/选择集/未知用户数据。 */
function writeDocument(): string {
  return JSON.stringify({
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      {
        id: 'ly-1',
        name: 'Blocks',
        visible: true,
        locked: false,
        order: 0,
        userStrings: { discipline: 'structure' },
      },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects: [
      {
        kind: 'block-definition',
        id: 'blk-1',
        layerId: 'ly-1',
        name: 'Widget',
        description: 'user widget',
        userStrings: { category: 'component' },
        objects: [
          { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0], userStrings: { role: 'edge' } },
          {
            kind: 'arc',
            id: 'cv-2',
            layerId: 'ly-1',
            center: [0.5, 0.5, 0],
            radius: 0.25,
            normal: [0, 0, 1],
            xAxis: [1, 0, 0],
            startAngle: 0,
            endAngle: 6.283185307179586,
            userStrings: { role: 'hole' },
          },
        ],
      },
      {
        kind: 'block-definition',
        id: 'blk-2',
        layerId: 'ly-1',
        name: 'Assembly',
        objects: [
          {
            kind: 'block-instance',
            id: 'bin-1',
            layerId: 'ly-1',
            definitionId: 'blk-1',
            transform: [1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          },
        ],
      },
      {
        kind: 'block-instance',
        id: 'bin-2',
        layerId: 'ly-1',
        definitionId: 'blk-2',
        transform: [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        userStrings: { role: 'instance' },
      },
      {
        kind: 'point',
        id: 'pt-1',
        layerId: 'ly-1',
        point: [5, 5, 0],
        userStrings: { role: 'marker' },
        userData: [
          {
            pluginId: '11111111-1111-1111-1111-111111111111',
            classId: '22222222-2222-2222-2222-222222222222',
            dataBase64: 'AAECAw==',
          },
        ],
      },
      { kind: 'line', id: 'cv-3', layerId: 'ly-1', start: [0, 0, 0], end: [0, 1, 0] },
    ],
    groups: [{ id: 'grp-1', name: 'Bracket', objectIds: ['pt-1', 'cv-3'] }],
    selectionSets: [{ id: 'sel-1', name: 'Preset', objectIds: ['pt-1'] }],
    userStrings: { site: 'r5' },
  })
}

let directory = ''
let fixturePath = ''

before(() => {
  directory = mkdtempSync(join(tmpdir(), 'bio-3dm-native-r5-'))
  if (binary === undefined) return
  const input = join(directory, 'doc.json')
  fixturePath = join(directory, 'fixture.3dm')
  writeFileSync(input, writeDocument(), 'utf8')
  const child = BunLikeSpawn(binary, ['--write-doc', input, '--out', fixturePath])
  assert.equal(child.status, 0, `sidecar --write-doc 失败：${child.stderr}`)
  assert.ok(child.stdout.includes('"type":"write-doc-done"'), child.stdout)
})

after(() => {
  if (directory !== '') rmSync(directory, { recursive: true, force: true })
})

/** 同步跑 sidecar（只用在 before 的夹具生成）。 */
function BunLikeSpawn(
  command: string,
  args: readonly string[],
): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(command, [...args], { encoding: 'utf8', timeout: 60_000 })
}

test('导入：块/嵌套实例/组/用户字符串/不透明用户数据/文档字符串', { skip }, async () => {
  const result = await import3dmFromPath(fixturePath, {
    backend: 'native',
    ...(binary !== undefined ? { binaryPath: binary } : {}),
    breps: false,
  })
  const document = result.document
  const definitions = document.objects.filter((object) => object.kind === 'block-definition')
  const instances = document.objects.filter((object) => object.kind === 'block-instance')
  assert.equal(definitions.length, 2)
  assert.equal(instances.length, 1)
  assert.equal(document.groups?.length, 1)
  assert.deepEqual(document.groups?.[0]?.objectIds.length, 2)
  assert.deepEqual(document.userStrings, { site: 'r5' })
  assert.deepEqual(document.layers[0]?.userStrings, { discipline: 'structure' })
  assert.deepEqual(instances[0]?.insert, [10, 0, 0])
  const widget = definitions.find((definition) => definition.name === 'Widget')
  const assembly = definitions.find((definition) => definition.name === 'Assembly')
  assert.ok(widget && assembly)
  assert.deepEqual(widget.userStrings, { category: 'component' })
  const nested = assembly.objects.find((inner) => inner.kind === 'block-instance')
  assert.ok(nested)
  assert.equal(nested.definitionId, widget.id)
  assert.deepEqual(nested.insert, [2, 0, 0])
  const marker = document.objects.find((object) => object.userStrings?.['role'] === 'marker')
  assert.ok(marker)
  assert.deepEqual(marker.userData, [
    {
      pluginId: '11111111-1111-1111-1111-111111111111',
      classId: '22222222-2222-2222-2222-222222222222',
      dataBase64: 'AAECAw==',
      archiveVersion: 80,
    },
  ])
  assert.equal(result.stats.blocks, 2)
  assert.equal(result.stats.blockInstances, 2)
  assert.equal(result.stats.groups, 1)
  assert.ok(result.stats.userStrings >= 6)
  assert.equal(result.stats.userDataOpaque, 1)
})

test('关闭 blocks/groups/userData：文档里没有块/组/用户元数据', { skip }, async () => {
  const result = await import3dmFromPath(fixturePath, {
    backend: 'native',
    ...(binary !== undefined ? { binaryPath: binary } : {}),
    breps: false,
    blocks: false,
    groups: false,
    userData: false,
  })
  const document = result.document
  assert.equal(document.objects.some((object) => object.kind === 'block-definition'), false)
  assert.equal(document.objects.some((object) => object.kind === 'block-instance'), false)
  assert.equal(document.groups, undefined)
  assert.equal(document.userStrings, undefined)
  assert.equal(document.objects.some((object) => object.userStrings !== undefined), false)
  assert.equal(document.objects.some((object) => object.userData !== undefined), false)
  assert.equal(result.stats.blocks, 0)
  assert.equal(result.stats.groups, 0)
  // 关闭后块定义内部对象按 sidecar 的 skippedByKind 聚合，不能静默消失。
  assert.ok((result.stats.skippedByKind['InstanceDefinitionObject'] ?? 0) > 0)
  assert.ok(result.warnings.some((warning) => warning.includes('没有可用的块定义')))
})
