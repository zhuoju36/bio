/**
 * `@building-in-one/bio-bundle-arch-scheme` —— 建筑方案官方 Base Bundle。
 *
 * 只做数据与组合：暴露清单（`ARCH_SCHEME_BUNDLE`）和一个便捷组合函数。
 * 不涉及 UI、安装或插件业务代码——那些仍是宿主与插件包的事。
 */

export { ARCH_SCHEME_BUNDLE } from './manifest.ts'
export { createArchSchemeBaseProfile } from './profile.ts'
