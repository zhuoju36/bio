/**
 * `bio-ifc-webifc` 的公开入口。
 *
 * 约定：适配器包同时 re-export 契约，调用方（M1 的 host 插件）只装一个包就能
 * 拿到 `IfcSession` 类型和 `createWebIfcParser()`，避免每个调用方都记两个包名。
 */
export { createWebIfcParser, type WebIfcParserOptions } from './parser.ts'
export {
  assertValidPartition,
  partitionSchedule,
  partitionWeights,
  productOrdinalMap,
  selectPartitionIds,
} from './partition.ts'
export * from './cache.ts'
export * from '@building-in-one/bio-ifc'
