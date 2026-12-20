/**
 * P304 视图状态：荷载显示四字段 + 「还原视图」的 store 契约。
 *
 * 这些状态是**本地视图偏好**（进 localStorage），不是文档/解析结果：
 *  - 三个分类开关彼此独立，同值不 emit；
 *  - 方向过滤白名单，坏值忽略；
 *  - `resetViewExtras()` 一次清掉所有附加显示、只 emit 一次，且**不动选择**。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { store } from './store.js'

/** 保存 / 恢复 store 的一批视图字段（测试之间不互相污染）。 */
function snapshot() {
  return {
    resultView: store.resultView,
    showPointLoads: store.showPointLoads,
    showFrameLoads: store.showFrameLoads,
    showSurfaceLoads: store.showSurfaceLoads,
    showGravity: store.showGravity,
    showLabels: store.showLabels,
    showUndeformed: store.showUndeformed,
    loadDirectionFilter: store.loadDirectionFilter,
    loadDisplayPatternId: store.loadDisplayPatternId,
    caseName: store.caseName,
    deformationContour: store.deformationContour,
    frameStressComponent: store.frameStressComponent,
    modeOrder: store.modeOrder,
    resultStep: store.resultStep,
    hiddenMemberIds: new Set(store.hiddenMemberIds),
    hiddenJointIds: new Set(store.hiddenJointIds),
    selection: store.selection,
    selectedMembers: [...store.selectedMembers],
    selectedNodes: [...store.selectedNodes],
    document: store.document,
  }
}

function restore(saved) {
  store.resultView = saved.resultView
  store.showPointLoads = saved.showPointLoads
  store.showFrameLoads = saved.showFrameLoads
  store.showSurfaceLoads = saved.showSurfaceLoads
  store.showGravity = saved.showGravity
  store.showLabels = saved.showLabels
  store.showUndeformed = saved.showUndeformed
  store.loadDirectionFilter = saved.loadDirectionFilter
  store.loadDisplayPatternId = saved.loadDisplayPatternId
  store.caseName = saved.caseName
  store.deformationContour = saved.deformationContour
  store.frameStressComponent = saved.frameStressComponent
  store.modeOrder = saved.modeOrder
  store.resultStep = saved.resultStep
  store.hiddenMemberIds = saved.hiddenMemberIds
  store.hiddenJointIds = saved.hiddenJointIds
  store.selection = saved.selection
  store.selectedMembers = saved.selectedMembers
  store.selectedNodes = saved.selectedNodes
  store.document = saved.document
}

test('三个荷载开关独立：只改自己那一类；同值不 emit；showLoads 是聚合视图', () => {
  const saved = snapshot()
  try {
    store.showPointLoads = false
    store.showFrameLoads = false
    store.showSurfaceLoads = false
    store.loadDirectionFilter = 'all'
    let events = 0
    const unsubscribe = store.subscribe(() => {
      events += 1
    })

    assert.equal(store.setShowPointLoads(true), true)
    assert.equal(events, 1)
    assert.deepEqual(
      [store.showPointLoads, store.showFrameLoads, store.showSurfaceLoads],
      [true, false, false],
      '开点荷载不能捎带框架/面荷载',
    )
    assert.equal(store.showLoads, true, 'showLoads = 任一分类开启（兼容旧入口）')

    assert.equal(store.setShowPointLoads(true), false, '同值不 emit')
    assert.equal(events, 1)

    assert.equal(store.setShowFrameLoads(true), true)
    assert.equal(events, 2)
    assert.deepEqual(
      [store.showPointLoads, store.showFrameLoads, store.showSurfaceLoads],
      [true, true, false],
    )

    // 总开关（设置页兼容入口）一次写三个。
    assert.equal(store.setShowLoads(false), true)
    assert.deepEqual(
      [store.showPointLoads, store.showFrameLoads, store.showSurfaceLoads],
      [false, false, false],
    )
    assert.equal(store.showLoads, false)
    assert.equal(store.setShowLoads(false), false)
    unsubscribe()
  } finally {
    restore(saved)
  }
})

test('方向过滤：白名单 all/gravity/global/local，坏值不改状态、不 emit', () => {
  const saved = snapshot()
  try {
    store.loadDirectionFilter = 'all'
    let events = 0
    const unsubscribe = store.subscribe(() => {
      events += 1
    })
    for (const value of ['gravity', 'global', 'local', 'all']) {
      assert.equal(store.setLoadDirectionFilter(value), true)
      assert.equal(store.loadDirectionFilter, value)
    }
    assert.equal(events, 4)
    for (const bad of ['down', '', null, 1]) {
      assert.equal(store.setLoadDirectionFilter(bad), false)
      assert.equal(store.loadDirectionFilter, 'all')
    }
    assert.equal(events, 4)
    unsubscribe()
  } finally {
    restore(saved)
  }
})

test('loadDisplayPatternOf：选中样式优先，未选/失效回落到第一条（不写回）', () => {
  const saved = snapshot()
  try {
    store.caseName = '风载'
    store.document = {
      patterns: [
        { id: 10, name: '恒载样式' },
        { id: 11, name: '风载样式' },
      ],
      loadCases: [{ name: '恒载' }, { name: '风载' }],
      loadCombinations: [{ name: '基本组合' }],
    }
    store.loadDisplayPatternId = null
    assert.equal(store.loadDisplayPatternOf(), 10, '没收到事件时回落第一条样式')

    // 需求 5：样式选择与结果工况是两个独立选择。
    assert.equal(store.setLoadDisplayPatternId(11), true)
    assert.equal(store.caseName, '风载', '设样式不改结果当前工况')
    assert.equal(store.loadDisplayPatternOf(), 11, '选中样式优先')
    assert.equal(store.setLoadDisplayPatternId(11), false, '同值不 emit')

    store.caseName = '基本组合'
    assert.equal(store.loadDisplayPatternOf(), 11, '结果换工况不影响荷载样式')

    store.loadDisplayPatternId = null
    store.caseName = null
    assert.equal(store.loadDisplayPatternOf(), 10, '未求解时用第一条样式画荷载')
    assert.equal(store.caseName, null, '回退是显示层默认值，不冒充用户选择')

    // 'all' = 全部样式（不是第一条，也不是关闭）。
    store.loadDisplayPatternId = 'all'
    assert.equal(store.loadDisplayPatternOf(), 'all')

    store.document = { patterns: [], loadCases: [], loadCombinations: [] }
    store.loadDisplayPatternId = null
    assert.equal(store.loadDisplayPatternOf(), null)
  } finally {
    restore(saved)
  }
})

test('setLoadDisplayPatternId：非法值忽略，换文档时 reconcileLoadDisplayPattern 清掉悬空选择', () => {
  const saved = snapshot()
  try {
    store.document = {
      patterns: [{ id: 10, name: '恒载样式' }, { id: 11, name: '风载样式' }],
      loadCases: [{ name: '恒载' }],
      loadCombinations: [],
    }
    store.caseName = '恒载'
    store.loadDisplayPatternId = null
    for (const bad of ['', '   ', 0, -1, 1.5, {}]) {
      assert.equal(store.setLoadDisplayPatternId(bad), false)
      assert.equal(store.loadDisplayPatternId, null)
    }

    assert.equal(store.setLoadDisplayPatternId('11'), true, '字符串数字（下拉原值）也接受')
    assert.equal(store.loadDisplayPatternId, 11)
    assert.equal(store.caseName, '恒载')

    assert.equal(store.setLoadDisplayPatternId('all'), true)
    assert.equal(store.loadDisplayPatternId, 'all')

    store.loadDisplayPatternId = 11
    store.document = { patterns: [{ id: 10, name: '恒载样式' }], loadCases: [], loadCombinations: [] }
    assert.equal(store.reconcileLoadDisplayPattern(), true, '新文档没有 #11 → 清空选择')
    assert.equal(store.loadDisplayPatternId, null)
    assert.equal(store.reconcileLoadDisplayPattern(), false, '已经合法/为空时不动')
  } finally {
    restore(saved)
  }
})

test('resetViewExtras：一次 emit 清掉全部附加显示，但不改变选择 / 结果数据', () => {
  const saved = snapshot()
  try {
    // 摆出一份"到处都开着"的视图状态。
    store.resultView = 'deformation'
    store.showPointLoads = true
    store.showFrameLoads = true
    store.showSurfaceLoads = true
    store.showGravity = true
    store.showLabels = true
    store.showUndeformed = true
    store.deformationContour = 'ux'
    store.frameStressComponent = 'vonMises'
    store.modeOrder = 3
    store.resultStep = 7
    store.hiddenMemberIds = new Set([2, 5])
    store.hiddenJointIds = new Set([7, 9])
    store.selection = { kind: 'member', id: 2 }
    store.selectedMembers = [2, 5]
    store.selectedNodes = [9]
    // 结果数据是模型数据，不是"附加显示"：reset 不能删。
    store.solution = { cases: [] }
    store.modal = { count: 5 }
    store.timeHistories = { TH: { frames: [] } }

    let events = 0
    const unsubscribe = store.subscribe(() => {
      events += 1
    })
    assert.equal(store.resetViewExtras(), true)
    assert.equal(events, 1, '一次 emit，不逐项触发多次重建')

    assert.equal(store.resultView, 'none')
    assert.deepEqual(
      [store.showPointLoads, store.showFrameLoads, store.showSurfaceLoads],
      [false, false, false],
    )
    assert.equal(store.showLoads, false)
    assert.equal(store.showGravity, false)
    assert.equal(store.showLabels, false, '信息标签也是附加信息：一起清掉')
    assert.equal(store.showUndeformed, false)
    assert.equal(store.loadDirectionFilter, 'all', '方向过滤属于显示偏好，reset 保持用户选择')
    assert.equal(store.deformationContour, 'magnitude')
    assert.equal(store.frameStressComponent, 'axial')
    assert.equal(store.modeOrder, 1)
    assert.equal(store.resultStep, 1)
    assert.equal(store.hiddenMemberIds.size, 0, '隐藏构件也属于附加显示：清除')
    assert.equal(store.hiddenJointIds.size, 0, '隐藏节点也属于附加显示：清除')

    // 选择 / 结果数据不动。
    assert.deepEqual(store.selection, { kind: 'member', id: 2 })
    assert.deepEqual(store.selectedMembers, [2, 5])
    assert.deepEqual(store.selectedNodes, [9])
    assert.deepEqual(store.solution, { cases: [] })
    assert.deepEqual(store.modal, { count: 5 })
    assert.deepEqual(store.timeHistories, { TH: { frames: [] } })

    // 已经是干净状态：再 reset 不再 emit。
    assert.equal(store.resetViewExtras(), false)
    assert.equal(events, 1)
    unsubscribe()
  } finally {
    restore(saved)
    store.solution = null
    store.modal = null
    store.timeHistories = null
  }
})

test('resetViewExtras({fitCamera:true})（P360）：干净状态也 emit 并请求 fit all，命令路径不变', () => {
  const saved = snapshot()
  const revisionBefore = store.viewResetRevision
  try {
    // 干净状态（只有首帧的默认值）。
    store.resultView = 'none'
    store.showPointLoads = false
    store.showFrameLoads = false
    store.showSurfaceLoads = false
    store.showGravity = false
    store.showLabels = false
    store.showUndeformed = false
    store.deformationContour = 'magnitude'
    store.frameStressComponent = 'axial'
    store.modeOrder = 1
    store.resultStep = 1
    store.hiddenMemberIds = new Set()

    let events = 0
    const unsubscribe = store.subscribe(() => {
      events += 1
    })
    // 手动命令（无选项）仍是"没改就不 emit"，相机由命令自己 fit。
    assert.equal(store.resetViewExtras(), false)
    assert.equal(events, 0)
    // 程序触发（解锁 / 求解收尾）：即使状态已干净，也要请求视口 fit all。
    assert.equal(store.resetViewExtras({ fitCamera: true }), true)
    assert.equal(events, 1)
    assert.equal(store.viewResetRevision, revisionBefore + 1)
    // 非法选项不放行相机请求（旧调用方误传字符串也不能乱动相机）。
    assert.equal(store.resetViewExtras('yes'), false)
    assert.equal(store.viewResetRevision, revisionBefore + 1)
    unsubscribe()
  } finally {
    restore(saved)
    store.viewResetRevision = revisionBefore
  }
})
