import type { PlatformEvents } from '@building-in-one/bio-core'

/**
 * 把平台事件表并入 Cordis 的事件系统。
 *
 * `@building-in-one/bio-core` 的 `PlatformEvents` 是**纯类型**契约，不依赖任何运行时；
 * 本文件是唯一的适配点：它把契约里的事件声明合并进 Cordis 的 `Events` 接口，
 * 于是 `ctx.emit('element.changed', payload)` 与 `ctx.on('element.changed', …)`
 * 在插件侧获得完整类型检查，而插件**不需要**直接依赖 Cordis 的类型。
 *
 * 这是 [ADR-0002](../../docs/adr/0002-cordis-adapter-layer.md) 的直接体现：
 * 平台承诺的是契约，Cordis 只是实现。
 */
declare module 'cordis' {
  interface Events extends PlatformEvents {}
}
