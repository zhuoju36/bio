/**
 * 2D-B 客户端契约：DWG top-level 打开的**缺失块**与**编组导入**。
 *
 * 守的决策点：
 *  - 块定义不在文档里时，INSERT 仍要能列出"未加载的块"（名字/图元数/插入次数）；
 *  - 按需加载块定义后，插入的 preview（显示/包围盒/拾取共用）立即恢复；
 *  - 加载块定义进撤销栈：撤销后回到"缺失"状态，不是悄悄改文档；
 *  - 编组导入的组名冲突/悬空句柄/空组要进报告与命令栏提示，组仍可用。
 *
 * 用最小 DOM 桩 + 可编程 fetch，跑的是真实 viewport 模块（与浏览器同一份代码）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { installDom, insertsOf, mountViewport } from './helpers.js'

/** 把 `/api/draft/open` 换成给定响应；返回记录下来的请求体。 */
function stubOpen(payload) {
  const bodies = []
  const baseFetch = globalThis.fetch
  globalThis.fetch = async (path, options = {}) => {
    if (String(path) === '/api/draft/open') {
      bodies.push(JSON.parse(options.body))
      return { ok: true, json: async () => payload }
    }
    return baseFetch(path, options)
  }
  return bodies
}

/** 可编程的 `/api/draft/blocks`。 */
function stubBlocks(handler) {
  const bodies = []
  const baseFetch = globalThis.fetch
  globalThis.fetch = async (path, options = {}) => {
    if (String(path) === '/api/draft/blocks') {
      const body = JSON.parse(options.body)
      bodies.push(body)
      const result = handler(body)
      if (result.ok === false) {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: result.message, missing: result.missing ?? [] }),
        }
      }
      return { ok: true, json: async () => result }
    }
    return baseFetch(path, options)
  }
  return bodies
}

const topLevelPayload = {
  name: 'top.dwg',
  path: '/tmp/bio-test-drafts/top.dwg',
  format: 'dwg',
  fileFormat: 'dwg',
  source: 'sidecar',
  readOnly: true,
  truncated: false,
  totalEntities: 100,
  emittedEntities: 14,
  blocksMode: 'top-level',
  blockEntitiesSkipped: 86,
  maxEntities: 200000,
  layers: ['0'],
  layerColors: [],
  blocks: [],
  layouts: [],
  xrefs: [],
  groups: [],
  groupImport: null,
  blockCatalog: [
    { name: 'COLUMN', entityCount: 4, referenced: true, emitted: false },
    { name: 'BEAM', entityCount: 2, referenced: true, emitted: false },
  ],
  entities: [
    { kind: 'insert', layer: '0', blockName: 'COLUMN', points: [0, 0] },
    { kind: 'insert', layer: '0', blockName: 'COLUMN', points: [100, 0] },
    { kind: 'insert', layer: '0', blockName: 'BEAM', points: [0, 100] },
    { kind: 'line', layer: '0', points: [0, 0, 10, 0] },
  ],
}

test('缺失块：top-level 打开后列出未加载块；加载后 preview/撤销都正确', async () => {
  installDom()
  const openBodies = stubOpen(topLevelPayload)
  const blockBodies = stubBlocks((body) => {
    assert.deepEqual(body.blocks, ['COLUMN'])
    return {
      blocks: [
        {
          name: 'COLUMN',
          basePoint: [0, 0, 0],
          entities: [
            { kind: 'line', rawType: 'LINE', layer: '0', points: [0, 0, 10, 0] },
            { kind: 'circle', rawType: 'CIRCLE', layer: '0', points: [5, 5, 2] },
          ],
        },
      ],
      missing: [],
    }
  })
  const { api, dispose } = await mountViewport()
  const originalError = console.error
  const errors = []
  console.error = (...args) => errors.push(args.join(' '))
  try {
    const opened = await api.openFile('top.dwg')
    assert.equal(opened.ok, true, opened.message)
    assert.deepEqual(openBodies.at(-1), { name: 'top.dwg' }, '默认策略由服务端决定')
    assert.equal(opened.blocksMode, 'top-level')
    assert.equal(opened.missingBlocks, 2)
    assert.match(opened.message, /2 个块未加载/)
    assert.match(opened.message, /块管理器/)

    const state = api.commandState()
    assert.equal(state.loadState.blocksMode, 'top-level')
    assert.equal(state.loadState.blockEntitiesSkipped, 86)
    assert.equal(state.missingBlocks, 2)
    assert.deepEqual(
      state.missingBlockRows.map((row) => row.name),
      ['COLUMN', 'BEAM'],
      '按插入次数排序（COLUMN 2 次、BEAM 1 次）',
    )
    assert.equal(state.missingBlockRows[0].entityCount, 4, '图元数来自块名清单')
    assert.equal(state.missingBlockRows[0].insertCount, 2)

    // 未加载时插入没有显示几何（不伪造），但选中/属性仍可读。
    assert.deepEqual(insertsOf(api, 'COLUMN')[0].preview, [])

    const loaded = await api.loadBlocks(['COLUMN'])
    assert.equal(loaded.ok, true, loaded.message)
    assert.deepEqual(blockBodies.at(-1), { name: 'top.dwg', blocks: ['COLUMN'] })
    assert.match(loaded.message, /已加载 1 个块定义：COLUMN/)
    assert.equal(api.blocks().length, 1)
    assert.equal(api.missingBlocks().length, 1)
    assert.equal(api.missingBlocks()[0].name, 'BEAM')
    // 插入的显示缓存恢复 → 显示/包围盒/拾取走同一份 preview。
    assert.equal(insertsOf(api, 'COLUMN')[0].preview.length, 2)
    assert.ok(insertsOf(api, 'COLUMN')[0].preview.some((piece) => piece.kind === 'circle'))
    assert.equal(api.commandState().missingBlocks, 1)

    // 块定义加载进撤销栈：撤销后回到缺失状态（而不是悄悄改文档）。
    api.runCommand('cmd:undo')
    assert.equal(api.blocks().length, 0)
    assert.equal(api.missingBlocks().length, 2)
    assert.deepEqual(insertsOf(api, 'COLUMN')[0].preview, [])

    assert.deepEqual(errors, [], `不应有监听器错误：${errors.join(' | ')}`)
  } finally {
    console.error = originalError
    dispose()
  }
})

test('缺失块：服务端未找到块名时给出可读失败，不静默', async () => {
  installDom()
  stubOpen({ ...topLevelPayload, blockCatalog: [], entities: [topLevelPayload.entities[0]] })
  stubBlocks((body) => ({
    ok: false,
    message: `图纸「top.dwg」里没有这些块定义：${body.blocks.join('、')}。`,
    missing: body.blocks,
  }))
  const { api, dispose } = await mountViewport()
  try {
    await api.openFile('top.dwg')
    // 没有块名清单时也能从 INSERT 列出缺块（图元数未知）。
    assert.deepEqual(
      api.missingBlocks().map((row) => row.name),
      ['COLUMN'],
    )
    assert.equal(api.missingBlocks()[0].entityCount, null)
    const loaded = await api.loadBlocks(['NOPE'])
    assert.equal(loaded.ok, false)
    assert.match(loaded.message, /没有这些块定义：NOPE/)
    assert.deepEqual(
      api.missingBlocks().map((row) => row.name),
      ['COLUMN'],
      '失败不改变现状：原来缺的块仍在',
    )
  } finally {
    dispose()
  }
})

test('编组导入：重叠名只保留第一个，悬空句柄/空组进报告与命令栏提示', async () => {
  installDom()
  const payload = {
    ...topLevelPayload,
    blocksMode: 'all',
    blockEntitiesSkipped: 0,
    blockCatalog: [],
    entities: [
      { kind: 'line', layer: '0', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '0', points: [10, 0, 10, 10] },
      { kind: 'line', layer: '0', points: [0, 10, 10, 10] },
    ],
    groups: [
      { name: 'GRP_A', description: '测试组', entities: [0, 1] },
      { name: 'grp_a', entities: [2] },
      { name: 'EMPTY', entities: [99] },
    ],
    groupImport: {
      total: 3,
      imported: 3,
      empty: 1,
      danglingHandles: 1,
      unnamed: 0,
      duplicateNames: ['grp_a'],
    },
  }
  stubOpen(payload)
  const { api, dispose } = await mountViewport()
  try {
    const opened = await api.openFile('top.dwg')
    assert.equal(opened.ok, true, opened.message)
    assert.equal(opened.groupCount, 2, '同名组只保留第一个')
    assert.match(opened.message, /编组名冲突：grp_a/)
    assert.match(opened.message, /1 个编组成员在本次加载的顶层图元里找不到/)
    assert.match(opened.message, /1 个编组没有可显示的成员/)

    const info = api.groupImportInfo()
    assert.deepEqual(info.duplicateNames, ['grp_a'])
    assert.equal(info.dangling, 1)
    assert.equal(info.empty, 1)
    assert.equal(info.imported, 2)

    assert.deepEqual(api.groups(), [
      { name: 'GRP_A', count: 2 },
      { name: 'EMPTY', count: 0 },
    ])
    const selected = api.selectGroup('GRP_A')
    assert.equal(selected.ok, true)
    assert.equal(api.selectionInfo().group, 'GRP_A')
    assert.equal(api.selectionInfo().count, 2)
    // 同名组后来者被丢掉：选中它没有意义，明确报"不存在"。
    assert.equal(api.selectGroup('grp_a').ok, false)
  } finally {
    dispose()
  }
})
