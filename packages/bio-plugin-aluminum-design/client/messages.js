/**
 * 铝合金结构客户端的枚举常量（与服务端 `src/types.ts` 同一组取值）。
 * 客户端是浏览器原样下发的 `.js`，不 import 服务端 TS；保存时服务端仍会校验。
 */
export const ALUMINUM_GRADES = ['6061-T4', '6061-T6', '6063-T5', '6063-T6', '6082-T4', '6082-T6']
export const HARDENING_CLASSES = ['weak', 'strong']
