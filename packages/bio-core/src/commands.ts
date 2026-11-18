/**
 * 命令栈（撤销 / 重做 / 事务）。
 *
 * 这是**通用机制**，不含任何专业语义：它只负责
 * "按什么顺序执行命令、怎么撤销、怎么重做、一组命令怎么原子地执行"。
 *
 * 专业模型自己决定"命令是什么"——
 * 例如结构专业知道"把梁截面从 600 改成 800"需要改哪些量、
 * 以及怎么改回去。
 *
 * 按 [ADR-0006](../../docs/adr/0006-vertical-recompute-horizontal-reconciliation.md)，
 * 横向没有依赖，一次操作只属于一个专业，
 * 因此撤销栈天然是**专业模型内部**的能力，平台不提供跨专业的一致撤销。
 */

/** 一条可撤销的命令。 */
export interface CommandEntry {
  /** 用于展示与审计的描述。 */
  readonly label?: string | undefined
  /** 执行命令。 */
  execute(): void
  /** 撤销命令。必须与 {@link execute} 严格互逆。 */
  revert(): void
}

/**
 * 由"执行并返回逆操作"构造命令。
 *
 * 这是最不容易写错的形式：逆操作由执行逻辑自己产生，
 * 不必在两处分别维护"改了什么"和"怎么改回去"。
 *
 * @param label 展示与审计用的描述
 * @param apply 执行逻辑，**必须返回**撤销时要做的事
 */
export function defineCommand(
  label: string | undefined,
  apply: () => () => void,
): CommandEntry {
  let undo: (() => void) | undefined
  return {
    label,
    execute() {
      undo = apply()
    },
    revert() {
      undo?.()
    },
  }
}

/**
 * 把多条命令组合成一条**原子**命令。
 *
 * - 撤销时按**逆序**执行；
 * - 若执行到一半失败，已执行的部分会被回滚，命令栈不留痕迹。
 */
export function combineCommands(
  label: string | undefined,
  parts: readonly CommandEntry[],
): CommandEntry {
  return {
    label,
    execute() {
      const done: CommandEntry[] = []
      try {
        for (const part of parts) {
          part.execute()
          done.push(part)
        }
      } catch (error) {
        for (let i = done.length - 1; i >= 0; i--) done[i]!.revert()
        throw error
      }
    },
    revert() {
      for (let i = parts.length - 1; i >= 0; i--) parts[i]!.revert()
    },
  }
}

/**
 * 命令栈。
 *
 * 典型用法：
 *
 * ```ts
 * const stack = new CommandStack()
 * stack.run(defineCommand('改梁截面', () => {
 *   model.setDepth(800)
 *   return () => model.setDepth(600)   // 逆操作
 * }))
 * stack.undo()   // 回到 600
 * stack.redo()   // 回到 800
 * ```
 */
export class CommandStack {
  readonly #undo: CommandEntry[] = []
  readonly #redo: CommandEntry[] = []

  /** 可撤销的命令数。 */
  get size(): number {
    return this.#undo.length
  }

  /** 是否可以撤销。 */
  get canUndo(): boolean {
    return this.#undo.length > 0
  }

  /** 是否可以重做。 */
  get canRedo(): boolean {
    return this.#redo.length > 0
  }

  /**
   * 执行一条命令并入栈。
   *
   * 执行失败时命令**不入栈**（栈保持原状），错误原样抛出。
   */
  run(entry: CommandEntry): void {
    entry.execute()
    this.#undo.push(entry)
    // 新命令清空重做栈——这是所有编辑器的标准行为
    this.#redo.length = 0
  }

  /**
   * 撤销最近一条命令。
   *
   * @returns 是否确实撤销了一条
   */
  undo(): boolean {
    const entry = this.#undo.pop()
    if (!entry) return false
    entry.revert()
    this.#redo.push(entry)
    return true
  }

  /**
   * 重做最近一条被撤销的命令。
   *
   * @returns 是否确实重做了一条
   */
  redo(): boolean {
    const entry = this.#redo.pop()
    if (!entry) return false
    entry.execute()
    this.#undo.push(entry)
    return true
  }

  /** 清空全部历史（撤销栈与重做栈）。 */
  clear(): void {
    this.#undo.length = 0
    this.#redo.length = 0
  }

  /** 历史（仅供展示与审计，只读）。 */
  history(): readonly CommandEntry[] {
    return [...this.#undo]
  }
}
