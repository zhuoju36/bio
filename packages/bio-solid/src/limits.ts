/**
 * 内核限额（契约层的**建议值**，实现可用配置覆盖）。
 *
 * 数字来自 ADR-0054 与 `docs/solid-wasm-benchmark.md`：
 * wasm 线性内存 2 GB 上限，1×1×1 立方体约 9.5 KB/件。这里不把 2 GB 当可用
 * 预算——布尔/网格化的瞬时峰值是输入的 2–5 倍，留出余量才不会被 OOM 打断。
 */

/** 导入原始文件上限：64 MB（base64 约 85 MB；HTTP 在解码前回 413）。 */
export const SOLID_MAX_IMPORT_BYTES = 64 * 1024 * 1024

/** 单内核会话的 body 数上限。超过时返回 `solid-memory-limit`，不是静默丢体。 */
export const SOLID_MAX_BODIES = 10_000

/**
 * wasm 线性内存预算：1.5 GB。
 *
 * 为什么不是 2 GB：`BRepMesh` / 布尔会把峰值推到稳态的 2–5 倍；
 * 到 2 GB 时 Emscripten 的 `maximum` 会直接 abort（worker 崩溃），
 * 而 1.5 GB 时我们还能返回一条可读错误并让调用方切原生后端。
 */
export const SOLID_MAX_HEAP_BYTES = 1_500 * 1024 * 1024

/** 单请求缺省超时：2 分钟（大 STEP 导入可能十几秒；布尔通常 < 1 s）。 */
export const SOLID_DEFAULT_TIMEOUT_MS = 120_000
