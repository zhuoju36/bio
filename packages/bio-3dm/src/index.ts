/**
 * `@building-in-one/bio-3dm` —— 3dm（Rhino/OpenNURBS）交换格式（M6 第一批）。
 *
 * 对外只有两个同步函数：`import3dm(bytes)` 与 `export3dm(document)`。
 * wasm 初始化在模块加载阶段用顶层 await 完成（见 `rhino.ts`），所以调用方
 * 不需要把导入/导出改写成 async。
 *
 * 边界：只依赖 `@building-in-one/bio-geo` 的文档契约与 `rhino3dm`；不碰 UI/HTTP，
 * 不做单位制转换以外的业务逻辑。
 */

export { import3dm } from './import.ts'
export { export3dm } from './export.ts'
export type { Export3dmOptions } from './export.ts'
export { BIO_3DM_ERROR_CODES, BIO_3DM_MAX_IMPORT_BYTES, Bio3dmError } from './types.ts'
export type { Bio3dmErrorCode, Export3dmResult, Import3dmResult } from './types.ts'
