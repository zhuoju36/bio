/**
 * `bio-ifc-webifc` 的解析测试（M0 验收）。
 *
 * 测试对象是**提交在仓库里的静态 fixture**（`test/fixtures/minimal-IFC4.ifc`），
 * 不联网、不依赖任何生成脚本。fixture 的单位故意是毫米，因此下面同时锁住：
 *  - web-ifc 的 `applyLinearScalingFactor` 把几何换算成了米；
 *  - 烘焙后的世界坐标轴系是 web-ifc 的 Y-up（墙高 3 在 Y 上）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { IfcParseError, type IfcSession, type IfcSpatialNode } from '@building-in-one/bio-ifc'

import { createWebIfcParser } from './index.ts'

const FIXTURE = new URL('../test/fixtures/minimal-IFC4.ifc', import.meta.url)
const FIXTURE_BYTES = new Uint8Array(readFileSync(FIXTURE))
const WALL_GUID = '7YvctVUKr0kugbFTf53O9L'

async function openFixture(): Promise<IfcSession> {
  return createWebIfcParser().open(FIXTURE_BYTES)
}

/** 深度优先找空间树节点；返回从根到该节点的路径（含根）。 */
function findPath(root: IfcSpatialNode, id: string): IfcSpatialNode[] | undefined {
  if (root.id === id) return [root]
  for (const child of root.children) {
    const path = findPath(child, id)
    if (path !== undefined) return [root, ...path]
  }
  return undefined
}

test('打开 fixture：schema/单位/楼层/构件数正确', async () => {
  const session = await openFixture()
  try {
    const summary = session.summary()
    assert.equal(summary.schema, 'IFC4')
    assert.equal(summary.projectName, 'Minimal IFC4')
    // 契约承诺输出单位恒为米；fixture 原始单位是 mm，这里同时验证两者。
    assert.equal(summary.units.length, 'm')
    assert.equal(summary.sourceLengthUnit, 'mm')
    assert.equal(summary.storeys.length, 1)
    assert.equal(summary.storeys[0]?.id, '22')
    assert.equal(summary.storeys[0]?.name, 'Level 1')
    assert.equal(summary.storeys[0]?.guid, '3YvctVUKr0kugbFTf53O9L')
    assert.equal(summary.elementCount, 1)
    assert.equal(session.diagnostics().filter((item) => item.severity === 'error').length, 0)
  } finally {
    session.close()
  }
})

test('空间树至少 5 层：project → site → building → storey → element', async () => {
  const session = await openFixture()
  try {
    const tree = session.tree()
    assert.equal(tree.kind, 'project')
    assert.equal(tree.id, '16')

    const path = findPath(tree, '40')
    assert.ok(path !== undefined, '空间树里必须能找到墙 #40')
    assert.deepEqual(
      path.map((node) => node.kind),
      ['project', 'site', 'building', 'storey', 'element'],
    )
    assert.deepEqual(
      path.map((node) => node.type),
      ['IFCPROJECT', 'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCWALL'],
    )
    const wall = path.at(-1)
    assert.equal(wall?.name, 'Wall 01')
    assert.equal(wall?.guid, WALL_GUID)
    // 树的 element 节点与 elements() 用同一个 id，M1 选择集才能直接对上。
    assert.equal(session.element('40')?.name, 'Wall 01')
  } finally {
    session.close()
  }
})

test('构件与属性：按 expressID/GUID 可回查，属性集含 Pset_WallCommon', async () => {
  const session = await openFixture()
  try {
    const elements = session.elements()
    assert.equal(elements.length, 1)
    const wall = elements[0]
    assert.equal(wall?.id, '40')
    assert.equal(wall?.type, 'IFCWALL')
    assert.equal(wall?.storeyId, '22')

    assert.deepEqual(session.element('40'), wall)
    assert.deepEqual(session.element(WALL_GUID), wall)
    assert.equal(session.element('不存在'), undefined)

    const sets = session.properties('40')
    const wallCommon = sets.find((set) => set.name === 'Pset_WallCommon')
    assert.ok(wallCommon !== undefined, '必须能读到 Pset_WallCommon')
    const properties = new Map(wallCommon.properties.map((property) => [property.name, property.value]))
    assert.equal(properties.get('IsExternal'), 'true')
    assert.equal(properties.get('Reference'), 'Wall-01')

    // 分页接口是 M1 懒加载路径的基础，越界不能抛。
    assert.deepEqual(session.elements(1), [])
    assert.deepEqual(session.elements(0, 1).map((element) => element.id), ['40'])
  } finally {
    session.close()
  }
})

test('几何：至少一个 chunk，positions/indices 对齐且单位是米', async () => {
  const session = await openFixture()
  try {
    const chunks = session.geometry()
    assert.ok(chunks.length >= 1, 'fixture 的墙必须有可三角化几何')

    const chunk = chunks[0]
    assert.ok(chunk !== undefined)
    assert.equal(chunk.elementId, '40')
    assert.equal(chunk.positions.length % 3, 0)
    assert.ok(chunk.positions.length > 0)
    assert.equal(chunk.indices.length % 3, 0)
    assert.ok(chunk.indices.length > 0)
    assert.ok(chunk.positions.every((value) => Number.isFinite(value)))

    if (chunk.normals !== undefined) {
      assert.equal(chunk.normals.length, chunk.positions.length)
    }

    // 墙是 2000mm × 200mm × 3000mm。如果单位没换算，坐标会是几百/几千；
    // 这里断言世界包围盒（米）约 2 × 0.2 × 3，且 web-ifc 的 Y-up 让高度落在 Y 上。
    const xs: number[] = []
    const ys: number[] = []
    const zs: number[] = []
    for (let index = 0; index < chunk.positions.length; index += 3) {
      xs.push(chunk.positions[index] ?? 0)
      ys.push(chunk.positions[index + 1] ?? 0)
      zs.push(chunk.positions[index + 2] ?? 0)
    }
    const span = (values: number[]): number => Math.max(...values) - Math.min(...values)
    assert.ok(Math.abs(span(xs) - 2) < 0.01, `墙宽应为 2m，实际 ${span(xs)}`)
    assert.ok(Math.abs(span(ys) - 3) < 0.01, `墙高应为 3m，实际 ${span(ys)}`)
    assert.ok(Math.abs(span(zs) - 0.2) < 0.001, `墙厚应为 0.2m，实际 ${span(zs)}`)

    // 几何是惰性生成的，第二次调用必须命中缓存（chunk 对象同一），而不是重新三角化。
    const second = session.geometry()
    assert.equal(second[0], chunks[0])
    assert.equal(session.geometry(0, 1).length, 1)
  } finally {
    session.close()
  }
})

test('诊断：坏输入不抛未捕获异常，要么明确异常、要么有 error 诊断', async () => {
  // 1) 完全不是 STEP 文件：预检直接拒绝，不能落到 WASM 的 TypeError。
  await assert.rejects(
    createWebIfcParser().open(new TextEncoder().encode('这显然不是 IFC 文件')),
    (error: unknown) => error instanceof IfcParseError && error.code === 'not-step-ifc',
  )

  // 2) 空字节。
  await assert.rejects(
    createWebIfcParser().open(new Uint8Array()),
    (error: unknown) => error instanceof IfcParseError && error.code === 'empty-input',
  )

  // 3) 不支持的 schema：文件头声明 IFC5。
  const ifc5 = new TextDecoder().decode(FIXTURE_BYTES).replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC5'))")
  await assert.rejects(
    createWebIfcParser().open(new TextEncoder().encode(ifc5)),
    (error: unknown) => error instanceof IfcParseError && error.code === 'schema-unsupported',
  )

  // 4) 截断文件：web-ifc 可能勉强开出模型，也可能直接失败。两种都必须
  //    "可解释"：抛 IfcParseError，或开出的会话带着 error 诊断。
  const truncated = FIXTURE_BYTES.subarray(0, 1800)
  try {
    const session = await createWebIfcParser().open(truncated)
    try {
      const errors = session.diagnostics().filter((item) => item.severity === 'error')
      assert.ok(errors.length > 0, '截断文件要么抛错，要么在 diagnostics 里留下 error')
      assert.ok(errors.some((item) => item.code === 'file.truncated'))
    } finally {
      session.close()
    }
  } catch (error) {
    assert.ok(error instanceof IfcParseError, `截断文件应抛 IfcParseError，实际 ${String(error)}`)
    assert.ok(error.code.length > 0)
  }
})

test('close 幂等；关闭后读取抛 session-closed', async () => {
  const session = await openFixture()
  session.close()
  session.close()
  assert.throws(
    () => session.summary(),
    (error: unknown) => error instanceof IfcParseError && error.code === 'session-closed',
  )
})
