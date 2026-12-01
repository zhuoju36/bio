/**
 * `@building-in-one/bio-struct-from-draft` —— 结构专业：从图纸提取构件。
 *
 * 实现 ADR-0011 §7 的分工：**图纸在平台，提取规则在专业**。
 *
 * 这个包是**结构专业插件的一部分**，不是平台核心——平台不知道
 * "梁图层上的线是梁"这件事，只有结构知道。
 */
export * from './extract.ts'
export * from './segments.ts'
export * from './plan-dxf.ts'
export * from './triangulate.ts'
export * from './export-dxf.ts'
