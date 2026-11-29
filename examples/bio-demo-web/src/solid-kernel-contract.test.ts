/**
 * wasm 后端的 `SolidKernel` 基础合约 runner（K1）。
 *
 * 断言全部在 `solid-kernel-contract.ts` 里；这里只提供"怎么造一个 wasm
 * 内核"。K2 增加 native runner 时照抄这一个文件的结构、换掉 createKernel，
 * 不应该再写任何断言。
 */

import { defineSolidKernelContract } from './solid-kernel-contract.ts'
import { SolidKernelClientFactory } from './solid-kernel.ts'

defineSolidKernelContract({
  name: 'occt-wasm',
  createKernel: async () =>
    new SolidKernelClientFactory({
      // 真机 wasm 编译 + 首个请求：给足启动预算，避免慢机器上误报 503。
      timeoutMs: 180_000,
      startupTimeoutMs: 180_000,
    }).create(),
})
