/**
 * 原生 OCCT sidecar 的**线协议版本**（单一来源，K2 → K4）。
 *
 * 单独成文件的原因：运行期客户端（`protocol.ts`）与**发布打包脚本**
 * （`native/occt-sidecar/scripts/package-sidecar.mjs`）都要写同一个版本号。
 * 脚本要在没有构建产物（`dist/`）的机器上运行，所以不能 import 依赖
 * `@building-in-one/bio-solid` 的完整协议模块；这个文件没有任何运行时依赖，可以
 * 被 Node 的类型擦除直接加载。
 *
 * 语义：握手双方必须**相等**，不等于就拒绝启动。K3 的 body 能力是纯加法，
 * 所以版本仍是 1；将来改信封/字段语义时 +1。
 */

/** 线协议版本（握手不一致直接失败）。 */
export const NATIVE_SIDECAR_PROTOCOL_VERSION = 1
