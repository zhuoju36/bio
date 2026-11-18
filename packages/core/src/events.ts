import type { Discipline } from './model.ts'
import type { Guid } from './identity.ts'

/** 变更载荷。 */
export interface ChangePayload {
  readonly discipline: Discipline
  readonly guids: readonly Guid[]
  /** 变更来源：用户直接操作、派生重算、或外部导入。 */
  readonly reason: 'user' | 'recompute' | 'import'
}

/**
 * 平台事件表。
 *
 * 事件是联邦架构下的**跨专业通信机制**：
 * 各专业模型彼此不直接引用，只通过事件交换"谁变了"，
 * 由各自订阅并决定如何重算。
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
