/**
 * rhino3dm 模块的单点装载。
 *
 * 契约里的 `import3dm` / `export3dm` 是**同步**函数（HTTP/服务层导入一次 3dm
 * 不应该把整条调用链改成 async），而 rhino3dm 8.x 的 wasm 初始化是异步的
 * （`rhino3dm()` 返回 Promise）。这里用 **ESM 顶层 await** 把初始化提前到模块
 * 加载阶段：第一次 import 本包时等待 wasm 就绪，之后所有调用同步执行。
 *
 * 为什么不用懒加载 + 缓存 Promise：那样每次调用仍要面对 Promise，就无法兑现
 * 同步签名；顶层 await 是 ESM 里唯一既保持同步导出、又只初始化一次的做法。
 */

import rhino3dm from 'rhino3dm'

/** rhino3dm wasm 模块实例的类型（从模块工厂的返回值推导，避免手抄一份）。 */
export type RhinoModule = Awaited<ReturnType<typeof rhino3dm>>

/** 全局唯一的 rhino3dm wasm 实例。 */
export const rhino: RhinoModule = await rhino3dm()
