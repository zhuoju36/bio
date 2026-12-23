/**
 * 混凝土客户端查询 URL 拼装的单测（P333）。
 *
 * 钉住六维筛选 + 分页都真的进到了 `/api/concrete/query`，以及详情路径带
 * memberId；避免"界面上选了但请求里没带"的静默退化。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { concreteApi } from './api.js'

function stubFetch() {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify({ ok: true, query: { view: 'filters' }, detail: { memberId: 1 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return {
    calls,
    restore() {
      globalThis.fetch = original
    },
  }
}

test('filters：只请求 view=filters（打开对话框不拉结果行）', async () => {
  const stub = stubFetch()
  try {
    await concreteApi.filters()
    assert.equal(stub.calls.length, 1)
    assert.equal(stub.calls[0].url, '/api/concrete/query?view=filters')
  } finally {
    stub.restore()
  }
})

test('query：六维筛选 + 搜索 + 分页全部进入查询串', async () => {
  const stub = stubFetch()
  try {
    await concreteApi.query({
      view: 'stations',
      scope: 'selected',
      memberIds: [3, 1],
      material: 'Q355',
      section: 'H400',
      group: '首层柱',
      status: 'fail',
      combination: 'C2',
      q: ' 8.2.5 ',
      offset: 200,
      limit: 200,
    })
    const url = new URL(stub.calls[0].url, 'http://x')
    assert.equal(url.pathname, '/api/concrete/query')
    assert.equal(url.searchParams.get('view'), 'stations')
    assert.equal(url.searchParams.get('scope'), 'selected')
    assert.equal(url.searchParams.get('memberIds'), '3,1')
    assert.equal(url.searchParams.get('material'), 'Q355')
    assert.equal(url.searchParams.get('section'), 'H400')
    assert.equal(url.searchParams.get('group'), '首层柱')
    assert.equal(url.searchParams.get('status'), 'fail')
    assert.equal(url.searchParams.get('combination'), 'C2')
    assert.equal(url.searchParams.get('q'), '8.2.5')
    assert.equal(url.searchParams.get('offset'), '200')
    assert.equal(url.searchParams.get('limit'), '200')
  } finally {
    stub.restore()
  }
})

test('report：携带可选显示单位查询参数 force 与 length', async () => {
  const stub = stubFetch()
  try {
    await concreteApi.report('markdown', { force: 'N', length: 'mm' })
    const url = new URL(stub.calls[0].url, 'http://x')
    assert.equal(url.pathname, '/api/concrete/report')
    assert.equal(url.searchParams.get('format'), 'markdown')
    assert.equal(url.searchParams.get('force'), 'N')
    assert.equal(url.searchParams.get('length'), 'mm')
  } finally {
    stub.restore()
  }
})

test('query：空筛选不发空参数；detail 带 memberId', async () => {
  const stub = stubFetch()
  try {
    await concreteApi.query({ view: 'governing', scope: 'all', memberIds: [], material: '', q: '   ' })
    const url = new URL(stub.calls[0].url, 'http://x')
    assert.equal(url.searchParams.get('scope'), null)
    assert.equal(url.searchParams.get('memberIds'), null)
    assert.equal(url.searchParams.get('material'), null)
    assert.equal(url.searchParams.get('q'), null)
    await concreteApi.detail(7)
    assert.equal(stub.calls[1].url, '/api/concrete/detail?memberId=7')
  } finally {
    stub.restore()
  }
})

test('state：请求摘要视图（不拉整份逐站结果）', async () => {
  const stub = stubFetch()
  try {
    await concreteApi.state()
    assert.equal(stub.calls.length, 1)
    assert.equal(stub.calls[0].url, '/api/concrete/state?view=summary')
  } finally {
    stub.restore()
  }
})

test('run：默认只发空体，full:true 才显式请求旧全量', async () => {
  const stub = stubFetch()
  try {
    await concreteApi.run()
    assert.equal(stub.calls[0].url, '/api/concrete/run')
    assert.equal(stub.calls[0].init.method, 'POST')
    assert.equal(stub.calls[0].init.body, '{}')
    await concreteApi.run({ full: true })
    assert.equal(stub.calls[1].init.body, JSON.stringify({ full: true }))
  } finally {
    stub.restore()
  }
})

test('P340 members：filters 不带行，rows 带筛选/分页/ids', async () => {
  const stub = stubFetch()
  try {
    await concreteApi.members({ view: 'filters' })
    assert.equal(stub.calls[0].url, '/api/concrete/members?view=filters')
    await concreteApi.members({ view: 'rows', material: 'Q355', section: 'H400', group: '首层', q: ' 柱 ', ids: [2, 1], offset: 200, limit: 200 })
    const url = new URL(stub.calls[1].url, 'http://x')
    assert.equal(url.pathname, '/api/concrete/members')
    assert.equal(url.searchParams.get('view'), 'rows')
    assert.equal(url.searchParams.get('material'), 'Q355')
    assert.equal(url.searchParams.get('section'), 'H400')
    assert.equal(url.searchParams.get('group'), '首层')
    assert.equal(url.searchParams.get('q'), '柱')
    assert.equal(url.searchParams.get('ids'), '2,1')
    assert.equal(url.searchParams.get('offset'), '200')
    assert.equal(url.searchParams.get('limit'), '200')
  } finally {
    stub.restore()
  }
})

test('report：携带可选显示单位查询参数 force 与 length', async () => {
  const stub = stubFetch()
  try {
    await concreteApi.report('markdown', { force: 'N', length: 'mm' })
    const url = new URL(stub.calls[0].url, 'http://x')
    assert.equal(url.pathname, '/api/concrete/report')
    assert.equal(url.searchParams.get('format'), 'markdown')
    assert.equal(url.searchParams.get('force'), 'N')
    assert.equal(url.searchParams.get('length'), 'mm')
  } finally {
    stub.restore()
  }
})
