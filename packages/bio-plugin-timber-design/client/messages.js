/**
 * 木结构客户端的枚举常量。
 *
 * 与服务端 `src/types.ts` 同一组取值；**故意不 import 服务端 TS**：
 * 客户端模块是浏览器原样下发的 `.js`，不能加载 Node/TS 依赖。两边取值由
 * 服务端校验兜底（改一处漏一处会在保存时被 400 拒绝，不会静默写坏 sidecar）。
 */

export const TIMBER_GRADES = ['TC17', 'TC15', 'TC13', 'TC11']
export const TIMBER_GROUPS = ['A', 'B']
export const SERVICE_CONDITIONS = [
  'indoor',
  'outdoor',
  'high-temperature',
  'permanent-load',
  'timber-structure',
  'construction-short-term',
]
export const WORKING_LIVES = ['5', '25', '50', '100']
export const MOISTURE_CONDITIONS = ['air-dry', 'wet']
export const MEMBER_CATEGORIES = ['main', 'general', 'bracing']
export const LATERAL_BRACING = ['none', 'purlins', 'sheathing', 'sheathing-diaphragm', 'edges-fixed']
export const DEFLECTION_CATEGORIES = [
  'purlin',
  'rafter',
  'ceiling-beam',
  'floor-joist',
  'wall-stud-rigid',
  'wall-stud-flexible',
  'roof-girder-industrial',
  'roof-girder-civil-no-plaster',
  'roof-girder-civil-plaster',
]
