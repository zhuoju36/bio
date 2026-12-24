/**
 * 钢结构客户端的枚举常量。
 *
 * 与服务端 `src/types.ts` 同一组取值；**故意不 import 服务端 TS**：
 * 客户端模块是浏览器原样下发的 `.js`，不能加载 Node/TS 依赖。两边取值由
 * `client/logic.test.js` 的常量一致性断言 + 服务端校验共同钉住（改一处漏一处
 * 会在保存时被服务端 400 拒绝，不会静默写坏 sidecar）。
 */

export const STRUCTURAL_SYSTEMS = ['框架', '框架-支撑', '其他']
export const SEISMIC_CATEGORIES = ['甲类', '乙类', '丙类', '丁类']
export const SEISMIC_GRADES = ['一级', '二级', '三级', '四级', '非抗震']
export const SECTION_CLASSES = ['S1', 'S2', 'S3', 'S4', 'S5']
export const STABILITY_CURVES = ['a', 'b', 'c', 'd']
export const MEMBER_ROLES = ['column', 'beam', 'chord', 'brace']
export const STEEL_GRADES = ['Q235', 'Q355', 'Q390', 'Q420']
