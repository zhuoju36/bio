/**
 * `bio-sdf` 基准：球 / 盒 / 布尔（res=64）。
 *
 * 用法：`pnpm --filter @building-in-one/bio-sdf run bench`
 * 或仓库根：`node packages/bio-sdf/bench/bench.ts`
 *
 * 只跑进程内内核（`mode:'inline'`），避免把 worker 启动/消息往返算进 mesh 时间；
 * 数字口径与 P219 spike 报告一致：`meshMs` 是 wasm 内部计时，体积/面积用
 * `bio-mesh` 的纯函数复核，边计数用无向边使用次数。
 */

import {
  computeArea,
  computeVolume,
  countBoundaryEdges,
  countNonManifoldEdges,
} from '@building-in-one/bio-mesh'

import { createSdfKernel } from '../src/index.ts'
import type { SdfBounds, SdfMesh, SdfNode } from '../src/index.ts'

interface BenchCase {
  readonly name: string
  readonly node: SdfNode
  readonly bounds: SdfBounds
  readonly padding: number
}

const CASES: readonly BenchCase[] = [
  {
    name: '球 r=1',
    node: { op: 'sphere', r: 1 },
    bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
    padding: 0.02,
  },
  {
    name: '盒 2³',
    node: { op: 'box', size: [2, 2, 2] },
    bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
    padding: 0.02,
  },
  {
    name: '盒 ∪ 球（smooth k=0.2）',
    node: {
      op: 'smoothUnion',
      k: 0.2,
      children: [
        { op: 'box', size: [2, 2, 2] },
        { op: 'sphere', r: 1.2 },
      ],
    },
    bounds: { min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, 1.3] },
    padding: 0.02,
  },
  {
    name: '盒 − 球',
    node: {
      op: 'subtract',
      children: [
        { op: 'box', size: [2, 2, 2] },
        { op: 'sphere', r: 0.8 },
      ],
    },
    bounds: { min: [-1.1, -1.1, -1.1], max: [1.1, 1.1, 1.1] },
    padding: 0.02,
  },
]

const RESOLUTION = 64

function formatRow(result: SdfMesh): string {
  return [
    result.triangleCount.toString().padStart(7),
    computeVolume(result.mesh).toFixed(6).padStart(11),
    computeArea(result.mesh).toFixed(4).padStart(9),
    result.cells.toString().padStart(4),
    result.meshMs.toFixed(1).padStart(8),
    countBoundaryEdges(result.mesh).toString().padStart(5),
    countNonManifoldEdges(result.mesh).toString().padStart(5),
  ].join('  ')
}

async function main(): Promise<void> {
  const kernel = await createSdfKernel({ mode: 'inline' })
  try {
    console.log(`kernel: ${kernel.version}`)
    console.log(`heap:   ${(await kernel.heapBytes()) / (1024 * 1024)} MiB`)
    console.log(`resolution: ${RESOLUTION}`)
    console.log(
      [
        '用例'.padEnd(28),
        'tri'.padStart(7),
        'volume'.padStart(11),
        'area'.padStart(9),
        'cells'.padStart(4),
        'meshMs'.padStart(8),
        'bound'.padStart(5),
        'nonmf'.padStart(5),
      ].join('  '),
    )
    for (const bench of CASES) {
      const result = await kernel.mesh(bench.node, bench.bounds, RESOLUTION, bench.padding)
      console.log(`${bench.name.padEnd(28)}  ${formatRow(result)}`)
    }
  } finally {
    await kernel.close()
  }
}

await main()
