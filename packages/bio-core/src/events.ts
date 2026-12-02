import type { Discipline } from './model.ts'
import type { Guid } from './identity.ts'

/** 变更载荷。 */
export interface ChangePayload {
  readonly discipline: Discipline
  readonly guids: readonly Guid[]
  /**
   * 变更来源：用户直接操作、派生重算、或外部导入。
   *
   * `recompute` 表示**本专业内部**的推导链重算，
   * 不表示任何其他专业需要重算——横向没有依赖边。
   */
  readonly reason: 'user' | 'recompute' | 'import'
}

/**
 * 平台事件表。
 *
 * 事件是组合式架构下的**通知机制**，有语义完全不同的两类消费者：
 *
 *  - **纵向（同专业）**：专业模型自己订阅，按自身的推导链做增量重算；
 *  - **横向（跨专业）**：协调服务订阅，重新核对各专业的数据、报出矛盾。
 *
 * 横向**不触发**任何专业模型的重算——跨专业没有依赖边，
 * 详见 [ADR-0006](../../docs/adr/0006-vertical-recompute-horizontal-reconciliation.md)。
 *
 * 这些事件将映射到 Cordis 的分发模式（详见 `docs/ARCHITECTURE.md`）：
 *  - `element.*`   → `emit`   （观察，不阻断）
 *  - `model.*`     → `emit`
 *  - `coordination.completed` → `emit`
 */
export interface PlatformEvents {
  'element.changed': (payload: ChangePayload) => void
  'element.added': (payload: ChangePayload) => void
  'element.removed': (payload: ChangePayload) => void
  'storey.changed': (payload: ChangePayload) => void
  'model.recomputed': (payload: {
    readonly discipline: Discipline
    readonly elapsedMs: number
  }) => void
  'coordination.completed': (payload: {
    readonly issues: number
    readonly elapsedMs: number
  }) => void
  'profile.exported': (payload: {
    readonly profileId: string
    readonly exported: number
    readonly dropped: number
  }) => void
}

/** 事件名常量，避免散落的字面量拼写错误。 */
export const PLATFORM_EVENTS = {
  elementChanged: 'element.changed',
  elementAdded: 'element.added',
  elementRemoved: 'element.removed',
  storeyChanged: 'storey.changed',
  modelRecomputed: 'model.recomputed',
  coordinationCompleted: 'coordination.completed',
  profileExported: 'profile.exported',
} as const satisfies Record<string, keyof PlatformEvents>
