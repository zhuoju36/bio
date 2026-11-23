import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RegionRegistry } from './regions.ts'

/**
 * 区域注册表的最小 DOM 替身。
 *
 * 注册表只用到容器元素的 `className` / `dataset` / `append` / `insertBefore` /
 * `remove` / `textContent`；替身只实现这些，多一个都不实现——如果注册表偷偷
 * 用了别的 API，测试会以 TypeError 失败，而不是"在替身里能过、浏览器里崩"。
 */
class FakeElement {
  className = ''
  dataset: Record<string, string> = {}
  parentNode: FakeElement | null = null
  childNodes: FakeElement[] = []
  private text = ''

  /** 与真实 DOM 的 `children` 对齐：注册表用 DOM 顺序报告挂载顺序。 */
  get children(): FakeElement[] {
    return this.childNodes
  }

  get textContent(): string {
    return this.text + this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.text = String(value)
    this.childNodes = []
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentNode = this
      this.childNodes.push(node)
    }
  }

  insertBefore(node: FakeElement, reference: FakeElement): void {
    const index = this.childNodes.indexOf(reference)
    node.parentNode = this
    if (index < 0) this.childNodes.push(node)
    else this.childNodes.splice(index, 0, node)
  }

  remove(): void {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
    this.parentNode = null
  }
}

/** 记录创建出来的所有容器元素，便于断言渲染内容。 */
function createRegionDom(): {
  readonly createContainer: () => HTMLElement
  readonly created: FakeElement[]
} {
  const created: FakeElement[] = []
  return {
    createContainer: () => {
      const element = new FakeElement()
      created.push(element)
      return element as unknown as HTMLElement
    },
    created,
  }
}

function asFake(element: HTMLElement): FakeElement {
  return element as unknown as FakeElement
}

test('区域：贡献先注册，宿主声明区域时立刻挂载', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })
  const calls: string[] = []

  registry.register({
    to: 'results.sections',
    id: 'struct-workbench.extra',
    render(container) {
      calls.push('mount')
      container.textContent = '贡献 A'
      return () => calls.push('unmount')
    },
  })

  assert.deepEqual(registry.mountedIds('results.sections'), [], '宿主还没声明，不能挂')
  assert.deepEqual(calls, [])

  const container = registry.declare('results.sections', 'struct-workbench.results', {
    workspaceId: 'ws-1',
    data: undefined,
  })

  assert.equal(registry.isLive('results.sections'), true)
  assert.deepEqual(registry.mountedIds('results.sections'), ['struct-workbench.extra'])
  assert.deepEqual(calls, ['mount'])
  assert.match(asFake(container).textContent, /贡献 A/)
})

test('区域：宿主先声明，后注册的贡献立刻挂进去', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })
  const container = registry.declare('results.columns', 'struct-workbench.results', {
    workspaceId: null,
    data: undefined,
  })

  registry.register({
    to: 'results.columns',
    id: 'struct-workbench.moment',
    render(element) {
      element.textContent = '弯矩列'
      return () => {}
    },
  })

  assert.deepEqual(registry.mountedIds('results.columns'), ['struct-workbench.moment'])
  assert.match(asFake(container).textContent, /弯矩列/)
})

test('区域：多个贡献按 order 排序挂载（注册顺序无关）', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })

  for (const [id, order] of [
    ['plug.c', 30],
    ['plug.a', 10],
    ['plug.b', 20],
  ] as const) {
    registry.register({ to: 'results.sections', id, order, render: () => () => {} })
  }

  const container = registry.declare('results.sections', 'plug.results', {
    workspaceId: null,
    data: undefined,
  })

  assert.deepEqual(registry.mountedIds('results.sections'), ['plug.a', 'plug.b', 'plug.c'])
  assert.deepEqual(
    asFake(container).childNodes.map((child) => child.dataset['contribution']),
    ['plug.a', 'plug.b', 'plug.c'],
    'DOM 顺序必须与 order 一致',
  )
})

test('区域：宿主已声明后再注册，也按 order 插到正确位置', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })
  const container = registry.declare('results.sections', 'plug.results', {
    workspaceId: null,
    data: undefined,
  })

  registry.register({ to: 'results.sections', id: 'plug.first', order: 10, render: () => () => {} })
  registry.register({ to: 'results.sections', id: 'plug.last', order: 30, render: () => () => {} })
  registry.register({ to: 'results.sections', id: 'plug.middle', order: 20, render: () => () => {} })

  assert.deepEqual(registry.mountedIds('results.sections'), [
    'plug.first',
    'plug.middle',
    'plug.last',
  ])
  assert.deepEqual(
    asFake(container).childNodes.map((child) => child.dataset['contribution']),
    ['plug.first', 'plug.middle', 'plug.last'],
  )
})

test('区域：卸载宿主时贡献全部卸载，宿主再挂回来时贡献恢复', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })
  const mounts: string[] = []
  const unmounts: string[] = []

  registry.register({
    to: 'results.sections',
    id: 'plug.extra',
    render() {
      mounts.push('mount')
      return () => unmounts.push('unmount')
    },
  })

  const container = registry.declare('results.sections', 'plug.results', {
    workspaceId: null,
    data: undefined,
  })
  assert.equal(mounts.length, 1)

  registry.releaseOwner('plug.results')
  assert.deepEqual(unmounts, ['unmount'])
  assert.equal(registry.isLive('results.sections'), false)
  assert.equal(asFake(container).childNodes.length, 0, '宿主容器里的贡献也要移除')

  registry.declare('results.sections', 'plug.results', { workspaceId: null, data: undefined })
  assert.equal(mounts.length, 2, '贡献仍注册着，应重新挂载')
  assert.deepEqual(registry.mountedIds('results.sections'), ['plug.extra'])
})

test('区域：setData 用新数据重挂贡献', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })
  const seen: unknown[] = []

  registry.register({
    to: 'results.sections',
    id: 'plug.extra',
    render(_container, context) {
      seen.push(context.data)
      return () => {}
    },
  })

  registry.declare('results.sections', 'plug.results', {
    workspaceId: 'ws-1',
    data: { max: 1 },
  })
  assert.deepEqual(seen, [{ max: 1 }])

  registry.setData('plug.results', { max: 2 })
  assert.deepEqual(seen, [{ max: 1 }, { max: 2 }], 'setData 会重挂并带新 data')
  assert.deepEqual(registry.mountedIds('results.sections'), ['plug.extra'], '重挂不能重复')
})

test('区域：注销贡献会从已挂载区域卸载并移除 DOM', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })
  const unmounts: string[] = []
  const off = registry.register({
    to: 'results.sections',
    id: 'plug.extra',
    render: () => () => unmounts.push('unmount'),
  })
  const container = registry.declare('results.sections', 'plug.results', {
    workspaceId: null,
    data: undefined,
  })

  off()

  assert.deepEqual(unmounts, ['unmount'])
  assert.deepEqual(registry.mountedIds('results.sections'), [])
  assert.deepEqual(registry.registeredIds(), [])
  assert.equal(asFake(container).childNodes.length, 0)
  off() // 幂等：重复注销不应再卸载一次
  assert.deepEqual(unmounts, ['unmount'])
})

test('区域：贡献 id 重复 → 抛错', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })
  registry.register({ to: 'results.sections', id: 'plug.extra', render: () => () => {} })
  assert.throws(
    () => registry.register({ to: 'results.sections', id: 'plug.extra', render: () => () => {} }),
    /区域贡献 id 重复/,
  )
})

test('区域：同一宿主可声明多个区域，同一区域被两个宿主声明 → 抛错', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })
  registry.declare('results.sections', 'plug.first', { workspaceId: null, data: undefined })
  registry.declare('results.columns', 'plug.first', { workspaceId: null, data: undefined })
  assert.deepEqual(registry.liveRegionNames(), ['results.sections', 'results.columns'])

  assert.throws(
    () =>
      registry.declare('results.sections', 'plug.second', { workspaceId: null, data: undefined }),
    /已由面板 plug\.first 声明/,
  )
})

test('区域：单个贡献渲染抛错不影响其他贡献（故障隔离）', () => {
  const dom = createRegionDom()
  const errors: string[] = []
  const registry = new RegionRegistry({
    createContainer: dom.createContainer,
    onError: (message) => errors.push(message),
  })

  registry.register({
    to: 'results.sections',
    id: 'plug.boom',
    order: 10,
    render() {
      throw new Error('渲染炸了')
    },
  })
  registry.register({
    to: 'results.sections',
    id: 'plug.ok',
    order: 20,
    render(container) {
      container.textContent = '正常'
      return () => {}
    },
  })

  const container = registry.declare('results.sections', 'plug.results', {
    workspaceId: null,
    data: undefined,
  })

  assert.deepEqual(registry.mountedIds('results.sections'), ['plug.boom', 'plug.ok'])
  assert.match(asFake(container).textContent, /正常/)
  assert.match(asFake(container).textContent, /渲染失败/)
  assert.equal(errors.length, 1)
  assert.match(errors[0]!, /plug\.boom/)
})

test('区域：贡献 id 未带点 → 自动 legacy. 前缀并告警，仍能挂载', () => {
  const dom = createRegionDom()
  const warnings: string[] = []
  const registry = new RegionRegistry({
    createContainer: dom.createContainer,
    warn: (message) => warnings.push(message),
  })

  registry.register({ to: 'results.sections', id: 'old-contribution', render: () => () => {} })
  registry.declare('results.sections', 'plug.results', { workspaceId: null, data: undefined })

  assert.deepEqual(registry.registeredIds(), ['legacy.old-contribution'])
  assert.deepEqual(registry.mountedIds('results.sections'), ['legacy.old-contribution'])
  assert.equal(warnings.length, 1)
})

test('区域：未被声明的目标区域不会挂载（也不报错）', () => {
  const dom = createRegionDom()
  const registry = new RegionRegistry({ createContainer: dom.createContainer })
  registry.register({ to: 'nobody.declares.this', id: 'plug.orphan', render: () => () => {} })

  assert.deepEqual(registry.liveRegionNames(), [])
  assert.deepEqual(registry.registeredIds(), ['plug.orphan'])
  assert.deepEqual(registry.mountedIds('nobody.declares.this'), [])
})
