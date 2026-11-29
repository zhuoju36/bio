/**
 * `bio-sdf` 的 Node `worker_threads` 入口。
 *
 * 生命周期：
 *
 *  1. 启动时用 `workerData` 里的路径/二进制装载 libfive wasm，成功后发
 *     `{type:'ready', version}`；失败发 `{type:'init-error'}`，**不退出**，
 *     主线程能拿到可读原因（随后会 terminate 掉自己）。
 *  2. 请求在一条 Promise 链上串行执行：wasm 实例非线程安全，`mesh` 计算期间
 *     事件循环本来也不会响应新消息；显式串行让顺序在代码里也是确定的。
 *  3. 主线程 `terminate()` 是唯一的中断手段（wasm 计算不可取消）；超时由
 *     `worker-client.ts` 终止 worker，下一次请求重新装载。
 *
 * 不要直接 import 本文件：它要求 `parentPort` 存在，主线程 import 会抛
 * 明确的错误。
 */

import { parentPort, workerData } from 'node:worker_threads'

import { LibfiveSdfKernel } from './kernel.ts'
import type { LibfiveKernelOptions } from './kernel.ts'
import { toSdfErrorPayload } from './types.ts'
import type { SdfWorkerInit, SdfWorkerMessage, SdfWorkerRequest } from './worker-protocol.ts'

if (parentPort === null) {
  throw new Error(
    'bio-sdf worker 只能作为 worker_threads 入口运行：' +
      '请用 new Worker(new URL("./worker.ts", import.meta.url)) 启动，不要直接 import。',
  )
}
// 显式收窄：TS 的控制流分析不会把模块级 const 的 null 收窄带进函数体。
const port: NonNullable<typeof parentPort> = parentPort

const init = asWorkerInit(workerData)

void start(init)

async function start(options: SdfWorkerInit): Promise<void> {
  let kernel: LibfiveSdfKernel
  try {
    const kernelOptions: LibfiveKernelOptions = {
      ...(options.wasmPath === undefined ? {} : { wasmPath: options.wasmPath }),
      ...(options.wasmBinary === undefined ? {} : { wasmBinary: options.wasmBinary }),
      ...(options.cacheSize === undefined ? {} : { cacheSize: options.cacheSize }),
    }
    kernel = await LibfiveSdfKernel.create(kernelOptions)
  } catch (error) {
    post({ type: 'init-error', error: toSdfErrorPayload(error) })
    return
  }

  post({ type: 'ready', version: kernel.version })

  // 串行链：上一条的失败不影响下一条（每条请求各自结算）。
  let chain: Promise<void> = Promise.resolve()
  port.on('message', (message: SdfWorkerRequest) => {
    chain = chain.then(
      () => handle(kernel, message),
      () => handle(kernel, message),
    )
  })
}

async function handle(kernel: LibfiveSdfKernel, request: SdfWorkerRequest): Promise<void> {
  try {
    const result = await dispatch(kernel, request)
    post({ id: request.id, ok: true, result })
  } catch (error) {
    post({ id: request.id, ok: false, error: toSdfErrorPayload(error) })
  }
}

async function dispatch(kernel: LibfiveSdfKernel, request: SdfWorkerRequest): Promise<unknown> {
  switch (request.op) {
    case 'create-tree':
      return kernel.createTree(request.node)
    case 'mesh':
      return kernel.mesh(request.node, request.bounds, request.resolution, request.padding)
    case 'dispose':
      await kernel.dispose(request.handle)
      return null
    case 'heap-bytes':
      return kernel.heapBytes()
  }
}

/** 只接受对象形式的 workerData；缺省字段保持 undefined。 */
function asWorkerInit(value: unknown): SdfWorkerInit {
  if (typeof value !== 'object' || value === null) return {}
  const record = value as Record<string, unknown>
  return {
    ...(typeof record.wasmPath === 'string' ? { wasmPath: record.wasmPath } : {}),
    ...(record.wasmBinary instanceof Uint8Array ? { wasmBinary: record.wasmBinary } : {}),
    ...(typeof record.cacheSize === 'number' ? { cacheSize: record.cacheSize } : {}),
  }
}

/** `postMessage` 在 worker 已终止时会抛；此时主线程已不关心响应。 */
function post(message: SdfWorkerMessage): void {
  try {
    port.postMessage(message)
  } catch {
    // 主线程 terminate 后端口关闭；没有可恢复的动作。
  }
}
