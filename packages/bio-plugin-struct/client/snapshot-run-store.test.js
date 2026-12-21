/**
 * `/api/struct/state.run`（服务端恢复的 P150 结果）→ 视口 store 的单元测试。
 *
 * 钉住：重启后只打开项目、不求解，浏览器也必须真正拿到 `solution`；只有
 * `result.statuses` 全是 not-run 时不能造一个空结果；只有时程时把当前工况
 * 落到第一条时程，帧下拉才有历史可查。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { applySnapshotRun, store } from './store.js'

function resetStore() {
  store.workspaceId = 'portal-frame'
  store.document = { guid: 'g', loadCases: [{ name: '恒载', type: 'linear-static' }] }
  store.solution = null
  store.modal = null
  store.buckling = null
  store.caseName = null
  store.resultStep = 1
}

test('applySnapshotRun：静力 cases 转成 solution，默认工况取文档第一条有结果的', () => {
  resetStore()
  const applied = applySnapshotRun({
    solverId: 'femrs',
    inputHash: 'hash',
    elapsedMs: 12,
    result: {
      cases: {
        恒载: { kind: 'static', displacements: [0, 0, 0], reactions: [0] },
        风X: { kind: 'static', displacements: [1, 0, 0], reactions: [0] },
      },
      statuses: { 恒载: 'finished', 风X: 'finished' },
      problems: {},
      provenance: { inputHash: 'hash' },
    },
  })
  assert.equal(applied, true)
  assert.notEqual(store.solution, null)
  assert.deepEqual(Object.keys(store.solution.cases), ['恒载', '风X'])
  assert.equal(store.caseName, '恒载')
  assert.deepEqual(store.activeCase()?.displacements, [0, 0, 0])
})

test('applySnapshotRun：结果自带 caseName（施工阶段投影）优先于文档顺序', () => {
  resetStore()
  store.document = {
    guid: 'g',
    loadCases: [{ name: '三阶段施工', type: 'staged-construction' }],
  }
  const applied = applySnapshotRun({
    solverId: 'femrs',
    inputHash: 'hash-stage',
    elapsedMs: 12,
    caseName: '楼面梁格与板自重',
    stages: ['一层施工', '二层施工', '楼面梁格与板自重'],
    result: {
      cases: {
        一层施工: { kind: 'static', displacements: [0] },
        二层施工: { kind: 'static', displacements: [1] },
        楼面梁格与板自重: { kind: 'static', displacements: [2] },
      },
      statuses: {
        一层施工: 'finished',
        二层施工: 'finished',
        楼面梁格与板自重: 'finished',
      },
      problems: {},
      provenance: { inputHash: 'hash-stage' },
    },
  })
  assert.equal(applied, true)
  assert.equal(store.caseName, '楼面梁格与板自重', '默认结果应取投影声明的最后阶段')
  assert.equal(store.activeCase()?.displacements?.[0], 2)
})

test('applySnapshotRun：modal / buckling / 时程按工况一起恢复，切换工况同步派生显示槽', () => {
  resetStore()
  const cases = {
    模态: { kind: 'modal', modal: { frequencies: [1, 2], modes: [] } },
    屈曲: { kind: 'buckling', buckling: { factors: [3] } },
    时程: { kind: 'time-history', timeHistory: { dt: 0.01, steps: 1, displacements: [[0, 0, 0]] } },
  }
  const applied = applySnapshotRun({
    solverId: 'femrs',
    inputHash: 'hash2',
    result: {
      cases,
      combinations: {},
      statuses: { 模态: 'finished', 屈曲: 'finished', 时程: 'finished' },
      problems: {},
      provenance: { inputHash: 'hash2' },
    },
  })
  assert.equal(applied, true)
  assert.deepEqual(Object.keys(store.solution.cases), ['模态', '屈曲', '时程'])
  assert.equal(store.caseName, '模态')
  assert.notEqual(store.modal, null)
  assert.equal(store.buckling, null)
  assert.equal(store.activeTimeHistory(), null)

  store.setCase('屈曲')
  assert.equal(store.modal, null)
  assert.notEqual(store.buckling, null)
  store.setCase('时程')
  assert.equal(store.modal, null)
  assert.equal(store.buckling, null)
  assert.notEqual(store.activeTimeHistory(), null)

  // 只有时程结果时也按工况挑得到时程（不再是静力 cases 之外的旁路表）。
  resetStore()
  const onlyTime = applySnapshotRun({
    solverId: 'femrs',
    inputHash: 'hash2b',
    result: {
      cases: { 时程: cases.时程 },
      statuses: { 时程: 'finished' },
      problems: {},
      provenance: { inputHash: 'hash2b' },
    },
  })
  assert.equal(onlyTime, true)
  assert.equal(store.caseName, '时程')
  assert.notEqual(store.activeTimeHistory(), null)
})

test('applySnapshotRun：只有 not-run 状态、没有结果内容时不制造空 solution', () => {
  resetStore()
  const applied = applySnapshotRun({
    solverId: 'femrs',
    inputHash: 'hash3',
    result: {
      cases: {},
      statuses: { 恒载: 'not-run' },
      problems: {},
      provenance: { inputHash: 'hash3' },
    },
  })
  assert.equal(applied, false)
  assert.equal(store.solution, null)
  assert.equal(store.caseName, null)
})
