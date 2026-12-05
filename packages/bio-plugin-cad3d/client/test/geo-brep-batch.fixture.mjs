/**
 * M3 bbox 合批模块单测（子进程里加载真 three）。
 *
 * 覆盖：分组/分块与 id 映射、拾取代理 faceIndex 反查、选中只改顶点色、
 * 增量新增/删除只重建脏分块、sync 差异、释放。
 */
import assert from 'node:assert/strict'
import { register } from 'node:module'

register(new URL('./three-loader.mjs', import.meta.url))

const THREE = await import('three')
const { BrepBatchBuilder, createBrepBatchBuilder } = await import('../geo-brep-batch.js')

const results = []
function note(label, detail) {
  results.push({ label, ...detail })
  console.error(`PASS ${label}`)
}

function bboxEntry(id, offset = [0, 0, 0], options = {}) {
  return {
    id,
    bounds: {
      min: [offset[0], offset[1], offset[2]],
      max: [offset[0] + 1, offset[1] + 1, offset[2] + 1],
    },
    ...(options.color === undefined ? {} : { color: options.color }),
    ...(options.locked === undefined ? {} : { locked: options.locked }),
    ...(options.selected === undefined ? {} : { selected: options.selected }),
  }
}

/* 1) 分组/分块/id 映射 ------------------------------------------------------ */
{
  const builder = createBrepBatchBuilder({ recordsPerChunk: 2048 })
  const entries = []
  for (let index = 0; index < 5000; index += 1) {
    const x = (index % 10) * 3
    const y = (Math.floor(index / 10) % 10) * 3
    const z = Math.floor(index / 100) * 3
    entries.push(bboxEntry(`bp-${index}`, [x, y, z]))
  }
  builder.sync(entries)
  builder.flush()
  const info = builder.info()
  assert.equal(info.records, 5000)
  assert.ok(info.groups > 0)
  assert.equal(info.drawObjects, info.groups, '每个分组一个 LineSegments')
  assert.equal(info.pickProxies, info.groups, '每个分组一个拾取代理')
  assert.equal(info.vertices, 5000 * 8)
  assert.equal(info.edgeSegments, 5000 * 12)
  assert.equal(info.triangles, 5000 * 12)
  // 每个分块最多 recordsPerChunk 条记录。
  for (const group of builder.groups.values()) {
    assert.ok(group.records.length <= 2048, `分块 ${group.key} 超限`)
  }
  // 拾取代理不进场景：没有 parent。
  for (const proxy of builder.pickables()) assert.equal(proxy.parent, null)
  note('分组/分块/id 映射', { info })

  /* 2) 拾取 faceIndex → 记录 -------------------------------------------------- */
  {
    // 用单独的小场景：两个相距很远的 bbox，射线只可能命中目标那一个。
    const picker = createBrepBatchBuilder({ recordsPerChunk: 8 })
    picker.sync([bboxEntry('near', [0, 0, 0]), bboxEntry('far', [100, 0, 0])])
    picker.flush()
    const groupKey = picker.recordOf('near').groupKey
    const group = picker.groups.get(groupKey)
    const proxy = group.proxy
    const raycaster = new THREE.Raycaster(
      new THREE.Vector3(0.5, 0.5, 6),
      new THREE.Vector3(0, 0, -1),
    )
    const intersections = raycaster.intersectObject(proxy, false)
    assert.ok(intersections.length > 0, 'bbox 拾取代理必须能被射线命中')
    const faceIndex = intersections[0].faceIndex
    assert.ok(Number.isInteger(faceIndex) && faceIndex >= 0)
    const record = picker.recordAtTriangle(groupKey, faceIndex)
    assert.equal(record?.id, 'near', 'faceIndex/12 必须反查回同一个 Brep')
    // 没有命中三角形/坏 group 时返回 null，不抛异常。
    assert.equal(picker.recordAtTriangle('nope', 0), null)
    assert.equal(picker.recordAtTriangle(groupKey, -1), null)
    picker.dispose()
    note('拾取代理 faceIndex 反查', { id: record.id, faceIndex })
  }

  /* 3) 选中只改顶点色 -------------------------------------------------------- */
  {
    const groupKey = builder.groups.get([...builder.groups.keys()][0]).records[0].groupKey
    const group = builder.groups.get(groupKey)
    const record = group.records[0]
    const geometry = group.object.geometry
    const colorsBefore = geometry.attributes.color.array
    const positionsBefore = geometry.attributes.position.array
    const selectedBefore = record.selected
    const updated = builder.updateSelection(new Set([record.id]), [record.id])
    assert.equal(updated, 1)
    assert.equal(record.selected, true)
    assert.notEqual(record.selected, selectedBefore)
    // 同一份几何：只写了该记录 8 个顶点的颜色。
    assert.equal(group.object.geometry.attributes.color.array, colorsBefore, '颜色属性对象不变')
    assert.equal(group.object.geometry.attributes.position.array, positionsBefore, '顶点不重建')
    const index = group.records.indexOf(record)
    const colorStart = index * 8 * 3
    const selected = new THREE.Color(0xffb020)
    assert.ok(Math.abs(colorsBefore[colorStart] - selected.r) < 1e-6)
    // 未选中的记录颜色不变（先取一条别的记录）。
    const other = group.records[1]
    if (other !== undefined) {
      const otherIndex = group.records.indexOf(other)
      const otherStart = otherIndex * 8 * 3
      const otherColor = new THREE.Color(other.color)
      assert.ok(Math.abs(colorsBefore[otherStart] - otherColor.r) < 1e-6)
    }
    // 再取消选中：颜色回到基色。
    builder.updateSelection(new Set(), [record.id])
    assert.equal(record.selected, false)
    note('选中只改顶点色', { selectionUpdates: builder.info().selectionUpdates })
  }

  /* 4) 增量：新增/删除只重建受影响分块 ------------------------------------- */
  {
    const before = builder.info()
    const newEntry = bboxEntry('bp-new', [100, 100, 100])
    assert.equal(builder.addEntry(newEntry), true)
    const rebuilt = builder.flush()
    assert.ok(rebuilt.length >= 1)
    assert.equal(builder.info().records, before.records + 1)
    assert.equal(builder.info().drawObjects, before.drawObjects + 1, '新单元格只多一个分块')

    const rebuildsBefore = builder.info().rebuildCount
    const removed = builder.removeEntry('bp-new')
    assert.equal(removed, true)
    builder.flush()
    assert.equal(builder.info().records, before.records)
    assert.ok(builder.info().rebuildCount >= rebuildsBefore)
    assert.equal(builder.recordOf('bp-new'), null)
    assert.equal(builder.removeEntry('bp-new'), false)
  }

  /* 5) sync 差异：同样输入不变化，删掉一个才变化 --------------------------- */
  {
    const subset = entries.slice(0, 100)
    assert.equal(builder.sync(subset), true, '大量删除必须报告变化')
    assert.equal(builder.info().records, 100)
    assert.equal(builder.sync(subset), false, '同一份输入不应重复重建')
    const next = subset.filter((entry) => entry.id !== 'bp-0')
    assert.equal(builder.sync(next), true)
    assert.equal(builder.info().records, 99)
    assert.equal(builder.recordOf('bp-0'), null)
    note('sync 差异', { records: builder.info().records })
  }

  /* 6) 锁定分组：锁定对象进独立分组，锁定色 ------------------------------- */
  {
    const locked = createBrepBatchBuilder({ recordsPerChunk: 64 })
    locked.sync([
      bboxEntry('n-1', [0, 0, 0]),
      bboxEntry('l-1', [0, 0, 0], { locked: true }),
    ])
    locked.flush()
    const lockedInfo = locked.info()
    assert.equal(lockedInfo.records, 2)
    assert.equal(lockedInfo.groups, 2, '普通/锁定各一个分组')
    // 锁定组用锁定材质（透明度 0.45）。
    const lockedGroup = [...locked.groups.values()].find((group) => group.locked === true)
    assert.ok(lockedGroup !== undefined)
    assert.equal(lockedGroup.object.material.opacity, 0.45)
    locked.dispose()
  }

  builder.dispose()
  assert.equal(builder.objects().length, 0)
  assert.equal(builder.pickables().length, 0)
  note('释放', { ok: true })
}

process.stdout.write(JSON.stringify({ ok: true, results }))
