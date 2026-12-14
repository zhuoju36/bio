/**
 * `@building-in-one/bio-core` —— 平台契约包。
 *
 * 这里只有**契约**（类型 + 纯内存实现），没有任何运行时依赖，
 * 目的是让核心包可以被浏览器、Node、Worker、测试环境直接引用。
 *
 * 契约分层与职责见 `docs/ARCHITECTURE.md`。
 */
export * from './disposable.ts'
export * from './identity.ts'
export * from './model.ts'
export * from './spatial.ts'
export * from './coordination.ts'
export * from './ifc-profile.ts'
export * from './profile.ts'
export * from './plugins.ts'
export * from './version.ts'
export * from './dependency.ts'
export * from './commands.ts'
export * from './config.ts'
export * from './events.ts'
export * from './tools.ts'
export * from './ai-policy.ts'
export * from './guards.ts'
export * from './http.ts'
