/**
 * ADR-0098 §四.1：U2F 转换规划实现位于 `bio-struct-analysis`（纯文档变换层，
 * 使 S2K 导入与工作台共用同一实现），本文件从工作台包再导出以保持入口一致。
 */
export { planU2fConversion } from '@building-in-one/bio-struct-analysis'
export type {
  U2fConvertOptions,
  U2fConvertPlan,
  U2fConvertSummary,
  U2fConvertWarning,
} from '@building-in-one/bio-struct-analysis'
