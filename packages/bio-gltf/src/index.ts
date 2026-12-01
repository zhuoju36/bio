/**
 * `@building-in-one/bio-gltf` —— glTF 2.0 / GLB 交换格式（M6 第二批）。
 *
 * 对外只有两个同步函数：`importGltf(bytes)` 与 `exportGltf(document)`。
 * 不依赖 `three` / `@gltf-transform/core`：导出直接拼 glTF JSON + GLB 二进制，
 * 导入自带最小 JSON/PBR 读取器。
 *
 * 边界：只依赖 `@building-in-one/bio-geo` 的文档契约；不碰 UI/HTTP，不做单位制
 * 转换以外的业务逻辑。
 */

export { importGltf } from './import.ts'
export { exportGltf } from './export.ts'
export { BIO_GLTF_ERROR_CODES, BioGltfError } from './types.ts'
export type { BioGltfErrorCode, ExportGltfResult, ImportGltfResult } from './types.ts'
