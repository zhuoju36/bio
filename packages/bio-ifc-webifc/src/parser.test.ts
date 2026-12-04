/**
 * `bio-ifc-webifc` 的解析测试（M0 验收 + M2 流式三角化验收）。
 *
 * 测试对象是**提交在仓库里的静态 fixture**（`test/fixtures/minimal-IFC4.ifc`）
 * 以及一个运行期合成的 1000 墙文件（`syntheticWalls(1000)`，不落盘）。两者都不
 * 联网、不依赖生成脚本。fixture 的单位故意是毫米，因此下面同时锁住：
 *  - web-ifc 的 `applyLinearScalingFactor` 把几何换算成了米；
 *  - 烘焙后的世界坐标轴系是 web-ifc 的 Y-up（墙高 3 在 Y 上）。
 *
 * M2 新增的三条契约（见 bio-ifc 的 `IfcSession` 注释）各有独立测试：
 *  1. `streamGeometry()` 逐个产出、顺序稳定、单消费者；
 *  2. `geometry()` 只读已缓存结果，绝不触发三角化；
 *  3. `geometryStatus()` 反映 ready/cached/complete。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  IfcParseError,
  type IfcGeometryStatus,
  type IfcMeshChunk,
  type IfcSession,
  type IfcSpatialNode,
} from '@building-in-one/bio-ifc'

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

/**
 * 合成一个含 `count` 堵墙的 IFC4 文件（内存字节，不落盘）。
 *
 * 为什么需要它：fixture 只有一堵墙，测不出"批次化流"真正关心的事情——
 * 多个批次之间能否让出、缓存是否逐个增长、顺序是否稳定。
 *
 * 结构上刻意让 1000 堵墙**共享同一个 IfcProductDefinitionShape**（#39），
 * 只改各自的 IfcLocalPlacement：这既贴近真实模型的重复构件（标准层门窗），
 * 也让合成文件只有 ~1000 条 IfcWall 而不是 1000 份几何定义。
 */
function syntheticWalls(count: number): Uint8Array {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('synthetic-walls.ifc','2026-12-04T00:00:00',('BiO'),('BiO'),'BiO','BiO','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPERSON($,$,'BiO',$,$,$,$,$);",
    "#2=IFCORGANIZATION($,'BiO',$,$,$);",
    '#3=IFCPERSONANDORGANIZATION(#1,#2,$);',
    "#4=IFCAPPLICATION(#2,'0.1.1','BiO','bio');",
    '#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);',
    '#6=IFCCARTESIANPOINT((0.,0.,0.));',
    '#7=IFCDIRECTION((1.,0.,0.));',
    '#8=IFCDIRECTION((0.,0.,1.));',
    '#9=IFCAXIS2PLACEMENT3D(#6,$,$);',
    '#10=IFCLOCALPLACEMENT($,#9);',
    "#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);",
    "#12=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#11,$,.MODEL_VIEW.,$);",
    '#13=IFCUNITASSIGNMENT((#14,#15));',
    '#14=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    '#15=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
    "#16=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',#5,'Synthetic 1000 Walls',$,$,$,$,(#11),#13);",
    '#17=IFCLOCALPLACEMENT(#10,#9);',
    "#18=IFCSITE('1YvctVUKr0kugbFTf53O9L',#5,'Site',$,$,#17,$,$,.ELEMENT.,$,$,$,$,$);",
    '#19=IFCLOCALPLACEMENT(#10,#9);',
    "#20=IFCBUILDING('2YvctVUKr0kugbFTf53O9L',#5,'Building',$,$,#19,$,$,.ELEMENT.,$,$,$);",
    '#21=IFCLOCALPLACEMENT(#10,#9);',
    "#22=IFCBUILDINGSTOREY('3YvctVUKr0kugbFTf53O9L',#5,'Level 1',$,$,#21,$,$,.ELEMENT.,0.);",
    "#23=IFCRELAGGREGATES('4YvctVUKr0kugbFTf53O9L',#5,$,$,#16,(#18));",
    "#24=IFCRELAGGREGATES('5YvctVUKr0kugbFTf53O9L',#5,$,$,#18,(#20));",
    "#25=IFCRELAGGREGATES('6YvctVUKr0kugbFTf53O9L',#5,$,$,#20,(#22));",
    // 共享的 2000mm × 200mm × 3000mm 拉伸体（与 fixture 同一几何）。
    '#30=IFCCARTESIANPOINT((0.,0.,0.));',
    '#31=IFCAXIS2PLACEMENT3D(#30,$,$);',
    '#33=IFCCARTESIANPOINT((0.,0.,0.));',
    '#34=IFCAXIS2PLACEMENT2D(#33,$);',
    "#35=IFCRECTANGLEPROFILEDEF(.AREA.,'WallRect',#34,2000.,200.);",
    '#36=IFCDIRECTION((0.,0.,1.));',
    '#37=IFCEXTRUDEDAREASOLID(#35,#9,#36,3000.);',
    "#38=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#37));",
    '#39=IFCPRODUCTDEFINITIONSHAPE($,$,(#38));',
  ]
  const wallIDs: number[] = []
  // 每堵墙 4 行：点 / 轴 placement / 局部 placement / IfcWall。基数 1000 起，
  // 避开上面的共享定义编号。
  for (let index = 0; index < count; index += 1) {
    const base = 1000 + index * 4
    lines.push(`#${base}=IFCCARTESIANPOINT((${index * 3},0.,0.));`)
    lines.push(`#${base + 1}=IFCAXIS2PLACEMENT3D(#${base},$,$);`)
    lines.push(`#${base + 2}=IFCLOCALPLACEMENT(#21,#${base + 1});`)
    const guid = `W${String(index + 1).padStart(21, '0')}`
    lines.push(
      `#${base + 3}=IFCWALL('${guid}',#5,'Wall ${index + 1}',$,$,#${base + 2},#39,'T${index + 1}',$);`,
    )
    wallIDs.push(base + 3)
  }
  lines.push(
    `#500000=IFCRELCONTAINEDINSPATIALSTRUCTURE('8YvctVUKr0kugbFTf53O9L',#5,$,$,(${wallIDs
      .map((id) => `#${id}`)
      .join(',')}),#22);`,
  )
  lines.push('ENDSEC;', 'END-ISO-10303-21;')
  return new TextEncoder().encode(lines.join('\n'))
}

/** 把一条几何流完整拉完，返回顺序数组。 */
async function drain(session: IfcSession): Promise<IfcMeshChunk[]> {
  const chunks: IfcMeshChunk[] = []
  for await (const chunk of session.streamGeometry()) chunks.push(chunk)
  return chunks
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

test('metadata:false（M3-L2）：summary 不变、元数据明确不可用、几何流逐块可用', async () => {
  const parser = createWebIfcParser()
  const full = await parser.open(FIXTURE_BYTES)
  const geometryOnly = await parser.open(FIXTURE_BYTES, { metadata: false })
  try {
    // 1) summary 的字段/取值必须与默认模式完全一致（元数据分离不改变对外契约）。
    assert.deepEqual(geometryOnly.summary(), full.summary())
    // 2) 元数据明确不可用：树是空占位、列表空、查不到构件、属性空。
    const tree = geometryOnly.tree()
    assert.deepEqual(tree.children, [])
    assert.equal(tree.id, '0')
    assert.equal(tree.kind, 'other')
    assert.deepEqual(geometryOnly.elements(), [])
    assert.deepEqual(geometryOnly.elements(0, 10), [])
    assert.equal(geometryOnly.element('40'), undefined)
    assert.equal(geometryOnly.element(WALL_GUID), undefined)
    assert.deepEqual(geometryOnly.properties('40'), [])
    assert.doesNotThrow(() => geometryOnly.primeProperties())
    // 3) 几何流完全可用（含分区）：与默认模式逐块字节一致。
    const expected = await drain(full)
    const actual = await drain(geometryOnly)
    assert.ok(actual.length >= 1)
    assert.equal(actual.length, expected.length)
    for (let index = 0; index < expected.length; index += 1) {
      const left = expected[index]
      const right = actual[index]
      assert.ok(left !== undefined && right !== undefined)
      assert.equal(right.elementId, left.elementId)
      assert.deepEqual(Array.from(right.positions), Array.from(left.positions))
      assert.deepEqual(Array.from(right.indices), Array.from(left.indices))
      assert.deepEqual(right.color, left.color)
    }
    // 4) 分区流同样可用（元数据关闭不影响分区筛产品）。
    const partitioned: IfcMeshChunk[] = []
    for await (const chunk of geometryOnly.streamGeometry({
      partition: { index: 0, total: 4 },
    })) {
      partitioned.push(chunk)
    }
    assert.ok(partitioned.length >= 1, '分区 0 应拿到 fixture 唯一的墙')
    // 5) 诊断口径不变（只有同一批解析诊断，不因跳过元数据多/少）。
    assert.deepEqual(
      geometryOnly.diagnostics().map((item) => `${item.code}|${item.message}`),
      full.diagnostics().map((item) => `${item.code}|${item.message}`),
    )
  } finally {
    full.close()
    geometryOnly.close()
  }
})

test('metadata:false 的 elementCount 与建树口径一致（合成 1000 墙）', async () => {
  const bytes = syntheticWalls(1000)
  const full = await createWebIfcParser().open(bytes)
  const geometryOnly = await createWebIfcParser().open(bytes, { metadata: false })
  try {
    assert.equal(geometryOnly.summary().elementCount, 1000)
    assert.deepEqual(geometryOnly.summary(), full.summary())
    // 几何流逐块一致（只抽首/中/尾，1000 块全比在这条用例里没有必要）。
    const expected = await drain(full)
    const actual = await drain(geometryOnly)
    assert.equal(actual.length, expected.length)
    for (const index of [0, Math.floor(expected.length / 2), expected.length - 1]) {
      const left = expected[index]
      const right = actual[index]
      assert.ok(left !== undefined && right !== undefined)
      assert.equal(right.elementId, left.elementId)
      assert.deepEqual(Array.from(right.positions), Array.from(left.positions))
      assert.deepEqual(Array.from(right.indices), Array.from(left.indices))
    }
  } finally {
    full.close()
    geometryOnly.close()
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

test('primeProperties 幂等，且不会改变属性结果（M2 后台索引路径）', async () => {
  const session = await openFixture()
  try {
    // 宿主在 open 之后、用户点击之前调用它；重复调用必须无副作用。
    session.primeProperties()
    session.primeProperties()
    const sets = session.properties('40')
    const wallCommon = sets.find((set) => set.name === 'Pset_WallCommon')
    assert.ok(wallCommon !== undefined)
    assert.equal(
      wallCommon.properties.find((property) => property.name === 'IsExternal')?.value,
      'true',
    )
  } finally {
    session.close()
  }
})

test('geometry 只读缓存：不触发三角化，流之前为空、流之后逐块可见', async () => {
  const session = await openFixture()
  try {
    // 1) 读接口不能偷偷启动三角化——这是 M2 与 M0/M1 最重要的语义差别。
    assert.deepEqual(session.geometry(), [])
    assert.deepEqual(session.geometry(0, 10), [])
    const before: IfcGeometryStatus = session.geometryStatus()
    assert.equal(before.ready, false)
    assert.equal(before.cached, 0)
    assert.equal(before.complete, false)
    assert.equal(before.stats, undefined, '还没开始就不该有 stats')

    // 2) 流式产出：fixture 的墙至少一个 chunk；产出一个就能在缓存里读到。
    const statuses: IfcGeometryStatus[] = []
    const streamed: IfcMeshChunk[] = []
    for await (const chunk of session.streamGeometry()) {
      streamed.push(chunk)
      statuses.push(session.geometryStatus())
    }
    assert.ok(streamed.length >= 1, 'fixture 的墙必须有可三角化几何')
    assert.ok(statuses.length >= 1)
    // 每个 yield 出来的 chunk 都已经在缓存里（ready），且缓存只会增长。
    for (let index = 0; index < statuses.length; index += 1) {
      const status = statuses[index]
      assert.equal(status?.ready, true)
      assert.equal(status?.cached, index + 1)
      if (index > 0) {
        assert.ok((status?.cached ?? 0) > (statuses[index - 1]?.cached ?? 0))
      }
    }
    // `complete` 在消费者取到 done 之后才置位：这是流语义（还有没有下一个）。
    const last: IfcGeometryStatus = session.geometryStatus()
    assert.equal(last.complete, true)
    assert.equal(last.cached, streamed.length)
    assert.equal(last.stats?.chunkCount, streamed.length)
    assert.ok((last.stats?.vertexCount ?? 0) > 0)
    assert.equal(last.stats?.complete, true)

    // 3) geometry() 返回的就是流产出的对象（缓存），不是重新三角化的副本。
    const cached = session.geometry()
    assert.equal(cached.length, streamed.length)
    assert.equal(cached[0], streamed[0])
    assert.equal(session.geometry(0, 1).length, 1)

    const chunk = streamed[0]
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
  } finally {
    session.close()
  }
})

test('streamGeometry 单消费者：第二次启动抛 geometry-already-streaming', async () => {
  const session = await openFixture()
  try {
    await drain(session)
    await assert.rejects(
      async () => {
        for await (const _chunk of session.streamGeometry()) {
          // 不会走到这里：启动即抛。
        }
      },
      (error: unknown) =>
        error instanceof IfcParseError && error.code === 'geometry-already-streaming',
    )
    // 已经完成的流再次读取缓存仍然可用（客户端翻页不受影响）。
    assert.ok(session.geometry().length >= 1)
  } finally {
    session.close()
  }
})

test('合成 1000 墙：逐块产出、顺序稳定、缓存随流增长（M2 验收）', async () => {
  const bytes = syntheticWalls(1000)
  const first = await createWebIfcParser().open(bytes)
  const second = await createWebIfcParser().open(bytes)
  try {
    const streamed = await drain(first)
    assert.equal(streamed.length, 1000, '1000 堵墙应产出 1000 个 chunk')

    // 每个构件恰好一个 chunk，且 elementId 不重复；顺序按 expressID 单调递增。
    const ids = streamed.map((chunk) => Number(chunk.elementId))
    assert.equal(new Set(ids).size, ids.length)
    for (let index = 1; index < ids.length; index += 1) {
      assert.ok((ids[index] ?? 0) > (ids[index - 1] ?? 0), 'chunk 顺序必须稳定递增')
    }

    // 全部完成后，缓存条数与产物条数一致，且 stats 与逐个累加一致。
    const status = first.geometryStatus()
    assert.equal(status.cached, 1000)
    assert.equal(status.complete, true)
    assert.equal(status.ready, true)
    let vertices = 0
    let triangles = 0
    for (const chunk of streamed) {
      vertices += chunk.positions.length / 3
      triangles += chunk.indices.length / 3
    }
    assert.equal(status.stats?.vertexCount, vertices)
    assert.equal(status.stats?.triangleCount, triangles)
    assert.equal(first.geometry().length, 1000)

    // 顺序稳定：同一份字节再打开一次，产出的 elementId 序列必须完全相同。
    const again = await drain(second)
    assert.deepEqual(
      again.map((chunk) => chunk.elementId),
      streamed.map((chunk) => chunk.elementId),
    )
  } finally {
    first.close()
    second.close()
  }
})

test('合成 1000 墙：背压有界（暂停消费时缓存不无限增长）', async () => {
  const session = await createWebIfcParser().open(syntheticWalls(1000))
  try {
    const iterator = session.streamGeometry()[Symbol.asyncIterator]()
    const first = await iterator.next()
    assert.equal(first.done, false)
    // 第一批是 32 个构件：首个 chunk 交出来后，缓存最多领先一批。
    const paused = session.geometryStatus()
    assert.ok(paused.cached >= 1)
    assert.ok(paused.cached <= 32, `暂停时缓存应不超过一批，实际 ${paused.cached}`)
    assert.equal(paused.complete, false)

    // 消费者不继续取，流就不会往下跑：给事件循环几拍，缓存条数不变。
    const snapshot = paused.cached
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(session.geometryStatus().cached, snapshot)

    await iterator.return?.()
    // 提前结束流会被视为 complete：不会再产出新 chunk。
    assert.equal(session.geometryStatus().complete, true)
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

test('close 幂等；关闭后读取抛 session-closed，流式过程被关闭也能收尾', async () => {
  const session = await openFixture()
  session.close()
  session.close()
  assert.throws(
    () => session.summary(),
    (error: unknown) => error instanceof IfcParseError && error.code === 'session-closed',
  )
  assert.throws(
    () => session.geometryStatus(),
    (error: unknown) => error instanceof IfcParseError && error.code === 'session-closed',
  )

  // 流式途中关闭：生成器不能挂死，必须在下一批边界停下来。
  const streaming = await createWebIfcParser().open(syntheticWalls(1000))
  let count = 0
  for await (const _chunk of streaming.streamGeometry()) {
    count += 1
    if (count === 1) streaming.close()
  }
  assert.ok(count >= 1)
})
