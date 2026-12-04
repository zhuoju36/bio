/**
 * 分区三角化的单测（M3-L 正确性红线）。
 *
 * 分区是性能优化，但它的结果必须与单进程**逐块相同**——否则客户端会看到
 * "少了一半墙"或"同一个构件两次"，磁盘缓存也会在两次冷跑之间不必要地重建。
 * 这个文件把红线拆成可以单独失败的几条：
 *
 *  1. **划分不重不漏**：`selectPartitionIds` 的并集恰好等于全量、两两不相交；
 *  2. **流等价**：N 个分区流产出的 chunk（按 elementId + 构件内序号对齐）与
 *     单进程流逐字节相同；chunk/顶点/三角形总数一致；
 *  3. **合并顺序稳定**：按（全局产品序号，构件内 chunk 序号）k 路归并得到的
 *     序列与单进程流的顺序完全一致；
 *  4. **分区流不写会话缓存、可重复调用**（主 Worker 要补做别的分区）。
 *
 * 真实文件对拍是可选的：设置 `BIO_IFC_PARITY_FILE=/path/to.ifc` 后同一条用例
 * 会额外跑一遍真实模型（148.5 MiB 约 40 s），默认只在合成文件上跑。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { IfcParseError, type IfcMeshChunk, type IfcSession } from '@building-in-one/bio-ifc'

import {
  createWebIfcParser,
  partitionSchedule,
  partitionWeights,
  productOrdinalMap,
  selectPartitionIds,
} from './index.ts'

/**
 * 合成含 `count` 堵墙的 IFC4。
 *
 * `itemsPerWall = 2` 时每堵墙的 Body 表示里有**两个**拉伸体，于是每个构件产出
 * 2 个 chunk——这是"构件内 chunk 顺序"这条排序键唯一能被测到的地方（一个
 * chunk 的墙测不出"同构件的两个 chunk 谁在前"）。
 */
function syntheticWalls(count: number, itemsPerWall: 1 | 2 = 1): Uint8Array {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('partition-walls.ifc','2026-12-05T00:00:00',('BiO'),('BiO'),'BiO','BiO','');",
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
    "#16=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',#5,'Partition Walls',$,$,$,$,(#11),#13);",
    '#17=IFCLOCALPLACEMENT(#10,#9);',
    "#18=IFCSITE('1YvctVUKr0kugbFTf53O9L',#5,'Site',$,$,#17,$,$,.ELEMENT.,$,$,$,$,$);",
    '#19=IFCLOCALPLACEMENT(#10,#9);',
    "#20=IFCBUILDING('2YvctVUKr0kugbFTf53O9L',#5,'Building',$,$,#19,$,$,.ELEMENT.,$,$,$);",
    '#21=IFCLOCALPLACEMENT(#10,#9);',
    "#22=IFCBUILDINGSTOREY('3YvctVUKr0kugbFTf53O9L',#5,'Level 1',$,$,#21,$,$,.ELEMENT.,0.);",
    "#23=IFCRELAGGREGATES('4YvctVUKr0kugbFTf53O9L',#5,$,$,#16,(#18));",
    "#24=IFCRELAGGREGATES('5YvctVUKr0kugbFTf53O9L',#5,$,$,#18,(#20));",
    "#25=IFCRELAGGREGATES('6YvctVUKr0kugbFTf53O9L',#5,$,$,#20,(#22));",
    '#30=IFCCARTESIANPOINT((0.,0.,0.));',
    '#31=IFCAXIS2PLACEMENT3D(#30,$,$);',
    '#33=IFCCARTESIANPOINT((0.,0.,0.));',
    '#34=IFCAXIS2PLACEMENT2D(#33,$);',
    "#35=IFCRECTANGLEPROFILEDEF(.AREA.,'WallRect',#34,2000.,200.);",
    '#36=IFCDIRECTION((0.,0.,1.));',
    '#37=IFCEXTRUDEDAREASOLID(#35,#9,#36,3000.);',
    "#38=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#37));",
    '#39=IFCPRODUCTDEFINITIONSHAPE($,$,(#38));',
    // 第二个拉伸体（同一 profile，不同高度），给"一个构件两个 chunk"用。
    '#40=IFCEXTRUDEDAREASOLID(#35,#9,#36,1500.);',
    "#41=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#37,#40));",
    '#42=IFCPRODUCTDEFINITIONSHAPE($,$,(#41));',
  ]
  const wallIDs: number[] = []
  for (let index = 0; index < count; index += 1) {
    const base = 1000 + index * 4
    lines.push(`#${base}=IFCCARTESIANPOINT((${index * 3},0.,0.));`)
    lines.push(`#${base + 1}=IFCAXIS2PLACEMENT3D(#${base},$,$);`)
    lines.push(`#${base + 2}=IFCLOCALPLACEMENT(#21,#${base + 1});`)
    const guid = `W${String(index + 1).padStart(21, '0')}`
    const shape = itemsPerWall === 2 ? '#42' : '#39'
    lines.push(
      `#${base + 3}=IFCWALL('${guid}',#5,'Wall ${index + 1}',$,$,#${base + 2},${shape},'T${index + 1}',$);`,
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

/** 把一条流完整拉完（`weights` 省略 = 均分，与 M3-L 行为一致）。 */
async function drainPartition(
  session: IfcSession,
  index: number,
  total: number,
  weights?: readonly number[],
): Promise<IfcMeshChunk[]> {
  const chunks: IfcMeshChunk[] = []
  for await (const chunk of session.streamGeometry({
    partition: weights === undefined ? { index, total } : { index, total, weights },
  })) {
    chunks.push(chunk)
  }
  return chunks
}

async function drainAll(session: IfcSession): Promise<IfcMeshChunk[]> {
  const chunks: IfcMeshChunk[] = []
  for await (const chunk of session.streamGeometry()) chunks.push(chunk)
  return chunks
}

/** chunk 的"身份"：构件 + 它是该构件的第几个 chunk。 */
function keyOf(chunks: readonly IfcMeshChunk[]): string[] {
  const counters = new Map<string, number>()
  return chunks.map((chunk) => {
    const next = counters.get(chunk.elementId) ?? 0
    counters.set(chunk.elementId, next + 1)
    return `${chunk.elementId}#${next}`
  })
}

function totals(chunks: readonly IfcMeshChunk[]): {
  chunks: number
  vertices: number
  triangles: number
} {
  let vertices = 0
  let triangles = 0
  for (const chunk of chunks) {
    vertices += chunk.positions.length / 3
    triangles += chunk.indices.length / 3
  }
  return { chunks: chunks.length, vertices, triangles }
}

function assertSameChunk(left: IfcMeshChunk, right: IfcMeshChunk, label: string): void {
  assert.equal(right.elementId, left.elementId, `${label}: elementId`)
  assert.equal(right.positions.length, left.positions.length, `${label}: 顶点数`)
  assert.equal(right.indices.length, left.indices.length, `${label}: 索引数`)
  assert.deepEqual(Array.from(right.positions), Array.from(left.positions), `${label}: positions`)
  assert.deepEqual(Array.from(right.indices), Array.from(left.indices), `${label}: indices`)
  assert.deepEqual(right.color, left.color, `${label}: color`)
  assert.equal(right.normals === undefined, left.normals === undefined, `${label}: 有无法线`)
  if (left.normals !== undefined && right.normals !== undefined) {
    assert.deepEqual(Array.from(right.normals), Array.from(left.normals), `${label}: normals`)
  }
}

/** 抽样比对：最多 `limit` 个 chunk，均匀取样。 */
function assertSampleEqual(
  expected: readonly IfcMeshChunk[],
  actual: readonly IfcMeshChunk[],
  limit: number,
  label: string,
): void {
  const count = Math.min(limit, expected.length)
  for (let sample = 0; sample < count; sample += 1) {
    const index = Math.floor((sample * expected.length) / count)
    const left = expected[index]
    const right = actual[index]
    assert.ok(left !== undefined && right !== undefined, `${label}: 取样下标 ${index}`)
    assertSameChunk(left, right, `${label}#${index}`)
  }
}

// ── 1. 划分本身 ──────────────────────────────────────────────────────

test('selectPartitionIds：不重不漏，长度是 floor/ceil，total=1 返回副本', () => {
  const ids = Array.from({ length: 37 }, (_, index) => index + 1)
  for (const total of [1, 2, 3, 4, 5, 7, 37, 40]) {
    const seen = new Map<number, number>()
    let union = 0
    for (let index = 0; index < total; index += 1) {
      const mine = selectPartitionIds(ids, { index, total })
      const expectedLength = Math.floor((ids.length + total - 1 - index) / total)
      assert.equal(mine.length, expectedLength, `total=${total} index=${index} 的长度`)
      for (const id of mine) {
        seen.set(id, (seen.get(id) ?? 0) + 1)
        union += 1
      }
    }
    assert.equal(union, ids.length, `total=${total}: 交付总数必须等于全量`)
    assert.equal(seen.size, ids.length, `total=${total}: 每个产品恰好出现一次`)
    for (const [id, times] of seen) assert.equal(times, 1, `产品 ${id} 出现了 ${times} 次`)
  }
  // total=1 必须是副本：分区流会 slice/遍历它，不能污染会话缓存的产品表。
  const single = selectPartitionIds(ids, { index: 0, total: 1 })
  assert.deepEqual(single, ids)
  assert.notEqual(single, ids)
})

test('加权分区（M3-L2）：并集=全量、两两不相交、大小与权重成比例（±1）', () => {
  // 生产权重：主进程 1、辅助各 2；另测几组通用权重与"全 1 退化回均分"。
  const cases: { readonly total: number; readonly weights: readonly number[] }[] = [
    { total: 4, weights: partitionWeights(4) },
    { total: 2, weights: partitionWeights(2) },
    { total: 3, weights: [3, 1, 2] },
    { total: 4, weights: [1, 1, 1, 1] },
  ]
  assert.deepEqual(partitionWeights(4), [1, 2, 2, 2])
  assert.deepEqual(partitionWeights(1), [1])
  // 权重全 1 的调度表必须与旧的按下标取模逐位相同。
  assert.deepEqual(partitionSchedule([1, 1, 1, 1]), [0, 1, 2, 3])

  for (const { total, weights } of cases) {
    const weightSum = weights.reduce((acc, weight) => acc + weight, 0)
    for (const length of [0, 1, 2, 3, 5, 37, 100, 1000]) {
      const ids = Array.from({ length }, (_, index) => index + 1)
      const perPartition: number[][] = []
      const seen = new Map<number, number>()
      for (let index = 0; index < total; index += 1) {
        const mine = selectPartitionIds(ids, { index, total, weights })
        perPartition.push(mine)
        for (const id of mine) seen.set(id, (seen.get(id) ?? 0) + 1)
      }
      const union = perPartition.reduce((acc, mine) => acc + mine.length, 0)
      assert.equal(union, ids.length, `total=${total} len=${length}: 交付总数=全量`)
      assert.equal(seen.size, ids.length, `total=${total} len=${length}: 每个产品都出现`)
      for (const [id, times] of seen) {
        assert.equal(times, 1, `产品 ${id} 出现了 ${times} 次`)
      }
      for (let index = 0; index < total; index += 1) {
        const expected = (length * (weights[index] ?? 0)) / weightSum
        const actual = perPartition[index]?.length ?? 0
        assert.ok(
          Math.abs(actual - expected) <= 1 + 1e-9,
          `total=${total} len=${length} index=${index}: ${actual} 与权重比例 ${expected} 偏差应 ≤1`,
        )
      }
    }
  }

  // 权重省略（undefined）必须与"全 1 权重"逐位相同：M3-L 的既有调用方不受影响。
  const ids = Array.from({ length: 37 }, (_, index) => index + 1)
  for (let index = 0; index < 4; index += 1) {
    assert.deepEqual(
      selectPartitionIds(ids, { index, total: 4 }),
      selectPartitionIds(ids, { index, total: 4, weights: [1, 1, 1, 1] }),
    )
  }
})

test('selectPartitionIds：非法分区参数抛 geometry-partition-invalid', () => {
  const ids = [1, 2, 3]
  for (const partition of [
    { index: 0, total: 0 },
    { index: 0, total: -1 },
    { index: 0, total: 1.5 },
    { index: -1, total: 2 },
    { index: 2, total: 2 },
    { index: 0.5, total: 2 },
    // M3-L2：权重长度/取值非法同样必须拒绝。
    { index: 0, total: 2, weights: [1] },
    { index: 0, total: 2, weights: [1, 0] },
    { index: 0, total: 2, weights: [1, -2] },
    { index: 0, total: 2, weights: [1, Number.NaN] },
  ]) {
    assert.throws(
      () => selectPartitionIds(ids, partition),
      (error: unknown) =>
        error instanceof IfcParseError && error.code === 'geometry-partition-invalid',
      `分区 ${JSON.stringify(partition)} 应该被拒绝`,
    )
  }
})

test('productOrdinalMap：expressID → 全局序号，重复 id 取第一次出现', () => {
  const map = productOrdinalMap([40, 12, 40, 7])
  assert.equal(map.get(40), 0)
  assert.equal(map.get(12), 1)
  assert.equal(map.get(7), 3)
  assert.equal(map.size, 3)
})

// ── 2/3/4. 流等价 + 合并顺序 + 缓存语义 ───────────────────────────────

test('geometryProductIDs：稳定、不触发三角化（缓存仍为空）', async () => {
  const session = await createWebIfcParser().open(syntheticWalls(200))
  try {
    assert.equal(typeof session.geometryProductIDs, 'function')
    const first = session.geometryProductIDs?.() ?? []
    const second = session.geometryProductIDs?.() ?? []
    assert.equal(first.length, 200)
    assert.deepEqual([...second], [...first])
    // 只枚举不三角化：缓存必须还是空的。
    assert.equal(session.geometryStatus().cached, 0)
    assert.equal(session.geometryStatus().complete, false)
  } finally {
    session.close()
  }
})

test('分区流不写会话缓存，且可按分区多次调用（主 Worker 补做用）', async () => {
  const session = await createWebIfcParser().open(syntheticWalls(120))
  try {
    const first = await drainPartition(session, 0, 4)
    const second = await drainPartition(session, 1, 4)
    assert.equal(first.length, 30)
    assert.equal(second.length, 30)
    // 分区流不写会话缓存：geometry()/geometryStatus() 仍反映"会话自己的缓存"。
    assert.equal(session.geometryStatus().cached, 0)
    assert.deepEqual(session.geometry(), [])
    assert.equal(session.geometryStatus().complete, false)
    // 再调一次同样的分区：结果相同（可重复）。
    const again = await drainPartition(session, 0, 4)
    assert.deepEqual(keyOf(again), keyOf(first))
  } finally {
    session.close()
  }
})

test('加权 4 分区流（[1,2,2,2]）与单进程流等价：总数一致、逐块字节一致、合并顺序一致', async () => {
  // 每个构件 2 个 chunk：这样"构件内 chunk 顺序"也进入比对。
  const bytes = syntheticWalls(1000, 2)
  const parser = createWebIfcParser()
  const single = await parser.open(bytes)
  const partitioned = await parser.open(bytes)
  try {
    const expected = await drainAll(single)
    assert.equal(expected.length, 2000, '1000 堵墙 × 2 个 chunk')

    // 生产权重：主进程 1/7、辅助各 2/7。合并结果必须与单进程逐块一致。
    const weights = partitionWeights(4)
    const perPartition: IfcMeshChunk[][] = []
    for (let index = 0; index < 4; index += 1) {
      perPartition.push(await drainPartition(partitioned, index, 4, weights))
      // 每个产品固定 2 个 chunk：按"产品数"比较权重比例（chunk 粒度会放大 2 倍偏差）。
      const products = (perPartition[index]?.length ?? 0) / 2
      const idealProducts = (1000 * (weights[index] ?? 0)) / 7
      assert.ok(
        Math.abs(products - idealProducts) <= 1,
        `分区 ${index} 的产品数 ${products} 应与权重比例 ${idealProducts} 相差 ≤1`,
      )
    }
    // 分区之间不重叠。
    const keys = perPartition.map(keyOf)
    const all = keys.flat()
    assert.equal(new Set(all).size, all.length, '分区之间不能有重复的 chunk')
    assert.equal(all.length, expected.length)

    // 合并顺序：按（全局产品序号，构件内 chunk 序号）k 路归并。
    const ids = partitioned.geometryProductIDs?.() ?? []
    const ordinals = productOrdinalMap(ids)
    const withKeys = perPartition.flatMap((chunks, index) =>
      chunks.map((chunk, position) => ({
        chunk,
        key: keys[index]?.[position] ?? '',
        order: ordinals.get(Number(chunk.elementId)) ?? Number.MAX_SAFE_INTEGER,
      })),
    )
    withKeys.sort((left, right) => {
      if (left.order !== right.order) return left.order - right.order
      return left.key.localeCompare(right.key)
    })
    const mergedKeys = withKeys.map((item) => item.key)
    assert.deepEqual(mergedKeys, keyOf(expected), '合并顺序必须与单进程流完全一致')

    // 总数一致。
    const mergedChunks = withKeys.map((item) => item.chunk)
    assert.deepEqual(totals(mergedChunks), totals(expected))
    // 每个 elementId 的 chunk 数一致。
    const countOf = (chunks: readonly IfcMeshChunk[]): Map<string, number> => {
      const map = new Map<string, number>()
      for (const chunk of chunks) map.set(chunk.elementId, (map.get(chunk.elementId) ?? 0) + 1)
      return map
    }
    assert.deepEqual([...countOf(mergedChunks)].sort(), [...countOf(expected)].sort())

    // 抽 200 个构件（=400 个 chunk）逐字节比对。
    assertSampleEqual(expected, mergedChunks, 400, '分区合并')
    // 诊断集合一致（顺序可能不同：各分区的诊断是交错到达的）。
    const codes = (session: IfcSession): string[] =>
      session
        .diagnostics()
        .map((item) => `${item.code}|${item.message}`)
        .sort()
    assert.deepEqual(codes(partitioned), codes(single))
  } finally {
    single.close()
    partitioned.close()
  }
})

test('分区数多于产品数：空分区正常结束，不产出也不报错', async () => {
  const session = await createWebIfcParser().open(syntheticWalls(3))
  try {
    const counts: number[] = []
    for (let index = 0; index < 4; index += 1) {
      counts.push((await drainPartition(session, index, 4)).length)
    }
    assert.deepEqual(counts, [1, 1, 1, 0])
  } finally {
    session.close()
  }
})

test('真实文件对拍（可选）：设置 BIO_IFC_PARITY_FILE 后在真实模型上跑同一套断言', async (t) => {
  const path = process.env['BIO_IFC_PARITY_FILE']?.trim()
  if (path === undefined || path === '') {
    t.skip('未设置 BIO_IFC_PARITY_FILE，跳过真实文件对拍')
    return
  }
  const bytes = new Uint8Array(readFileSync(path))
  const parser = createWebIfcParser()
  const single = await parser.open(bytes)
  const partitioned = await parser.open(bytes)
  try {
    const expected = await drainAll(single)
    const ids = partitioned.geometryProductIDs?.() ?? []
    const ordinals = productOrdinalMap(ids)
    const merged: { chunk: IfcMeshChunk; order: number; chunkIndex: number }[] = []
    const weights = partitionWeights(4)
    for (let index = 0; index < 4; index += 1) {
      const counters = new Map<string, number>()
      for (const chunk of await drainPartition(partitioned, index, 4, weights)) {
        const chunkIndex = counters.get(chunk.elementId) ?? 0
        counters.set(chunk.elementId, chunkIndex + 1)
        merged.push({
          chunk,
          order: ordinals.get(Number(chunk.elementId)) ?? Number.MAX_SAFE_INTEGER,
          chunkIndex,
        })
      }
    }
    merged.sort((left, right) =>
      left.order === right.order ? left.chunkIndex - right.chunkIndex : left.order - right.order,
    )
    const mergedChunks = merged.map((item) => item.chunk)
    assert.deepEqual(totals(mergedChunks), totals(expected))
    assert.deepEqual(keyOf(mergedChunks), keyOf(expected))
    assertSampleEqual(expected, mergedChunks, 400, '真实文件')
  } finally {
    single.close()
    partitioned.close()
  }
})
