/**
 * 端部释放的**共享规则**：可用分量、固定顺序、写法校验与机构判定。
 *
 * 三处消费同一份实现，任何一处各写一遍都会漂移成"文档说合法、IR 说机构"：
 *
 *  - IR 校验（`validate.ts` 的 `element-release-*`）——求解器直接消费的权威输入；
 *  - 文档校验（`validate-document.ts` 的 `member-release-*`）——打开文档时就要报；
 *  - 派生（`bio-struct-model` 的 `derive.ts`）——绕过 store 直接派生时的最后一道闸。
 *
 * ## 为什么这里只做**逐端写法**与**机构**，不做"类型支持"
 *
 * 释放能不能落到一个单元上，取决于该层自己认识的东西：IR 看单元类型
 * （只有 `frame3d` 有释放入口），文档看构件种类（只有 frame 类构件可能派生
 * `frame3d`），派生看最终派生出的单元类型（自定义规则可能返回别的类型）。
 * 把"类型支持"塞进来会让三层各带一个用不上的参数。各层只复用
 * {@link parseReleaseEnd} / {@link releaseMechanismIssues}，自己造主体描述与错误码前缀。
 *
 * ## 顺序
 *
 * 同一端内各分量**顺序不构成语义**，但输出必须按 `ux、uy、uz、rx、ry、rz`
 * 的固定顺序（见 `AnalysisElement.releases` 的顺序约定）：`inputHash` 按原样
 * 哈希数组，只有规范化输出才能让等价模型得到同一哈希。
 */

import type { ReleaseDof } from './model.ts'

/**
 * 合法的端部释放自由度，顺序 = 局部 `[u, v, w, rx, ry, rz]`。
 *
 * 与 femrs `frame3d` 的每端 6 位掩码一一对应；改这里等于改内核契约，
 * 必须同时改 `bio-struct-solver-femrs` 的 `RELEASE_BITS`。
 */
export const RELEASE_DOFS: readonly ReleaseDof[] = ['du', 'dv', 'dw', 'ru', 'rv', 'rw']

/** 释放分量在 `[du, dv, dw, ru, rv, rw]` 中的下标。 */
export const RELEASE_DOF_INDEX: Readonly<Record<ReleaseDof, number>> = {
  du: 0,
  dv: 1,
  dw: 2,
  ru: 3,
  rv: 4,
  rw: 5,
}

/**
 * 两端同时释放就构成机构的**非弯曲**分量。
 *
 * 两端同名平动 → 该方向刚体平移；两端扭转 → 绕杆轴刚体转动。弯曲（`rv`/`rw`）
 * 两端释放是标准两端铰接，允许。
 */
export const RELEASE_MECHANISM_DOFS: readonly ReleaseDof[] = ['du', 'dv', 'dw', 'ru']

/** 运行期类型守卫：外部 JSON 里可能是任意值，不能直接喂给下标表。 */
export function isReleaseDof(value: unknown): value is ReleaseDof {
  return typeof value === 'string' && (RELEASE_DOFS as readonly string[]).includes(value)
}

/** 一条释放问题：`code` 已带层前缀（`element-release` / `member-release`）。 */
export interface ReleaseIssue {
  readonly code: string
  readonly message: string
}

/** 主体描述（`单元 3` / `构件 5（beam）`）与错误码前缀由调用层给。 */
export interface ReleaseSubject {
  /** 错误码前缀，例如 `element-release` / `member-release`。 */
  readonly codePrefix: string
  /** 主体描述，拼在消息开头，例如 `单元 3` / `构件 5（beam）`。 */
  readonly subject: string
  /**
   * 模型每结点自由度数；缺省 = 不检查"该分量在模型里存不存在"。
   *
   * 文档层没有"模型自由度"概念（它还没有派生），所以不传；IR 校验与派生
   * 传真实位宽（`dofs` / 规则里的 `dofs`）。
   */
  readonly dofs?: number
}

/** 单端释放的解析结果。 */
export interface ParsedReleaseEnd {
  /** 合法且去重后的分量，已按 {@link RELEASE_DOFS} 固定顺序排列。 */
  readonly dofs: readonly ReleaseDof[]
  /**
   * 该端**写了**释放：数组非空，或根本不是数组（写法坏但确实写了）。
   *
   * 与 `dofs.length > 0` 的区别只在"写法坏"的情形：空数组 / 缺省 = false，
   * 其余 = true。类型支持判断要用它，否则 `{ i: 'ry' }` 这种坏写法会被当成
   * "没有释放"而漏掉"该类型不支持释放"的提示。
   */
  readonly present: boolean
  readonly issues: readonly ReleaseIssue[]
}

/**
 * 解析**单个端**的释放写法。
 *
 * 契约：外部文档 / 外部 JSON 可能给出字符串、`null`、标量或未知分量。
 * 本函数**不抛异常**，逐项把问题收进 `issues` 并继续——校验器只读打开坏文档时
 * 需要看到"哪里坏了"，而不是一个 TypeError。
 */
export function parseReleaseEnd(
  released: unknown,
  end: 'i' | 'j',
  subject: ReleaseSubject,
): ParsedReleaseEnd {
  const label = `${subject.subject} 的 ${end} 端`
  // `undefined` = 该端没有写释放。`null` 不算缺省：JSON 里显式 null 是一个
  // 写坏的值，静默当成"没有释放"会让用户以为铰接生效、实际仍刚接。
  if (released === undefined) {
    return { dofs: [], present: false, issues: [] }
  }
  if (!Array.isArray(released)) {
    return {
      dofs: [],
      present: true,
      issues: [
        {
          code: `${subject.codePrefix}-invalid`,
          message:
            `${label}释放必须是数组（实际 ${describeReleaseValue(released)}）：` +
            '可用值 du/dv/dw（平动：轴力 / 局部 v / 局部 w 剪力）、' +
            'ru（扭转）、rv/rw（绕局部 v/w 弯曲），例如 ["rv", "rw"]。',
        },
      ],
    }
  }

  const present = released.length > 0
  const issues: ReleaseIssue[] = []
  const seen = new Set<ReleaseDof>()
  // `Array.isArray` 只把未知值收窄到 `any[]`；显式转成 `unknown[]`，
  // 让下面逐个做类型守卫，而不是让 `any` 一路流进 RELEASE_DOF_INDEX 的下标。
  for (const dof of released as readonly unknown[]) {
    if (!isReleaseDof(dof)) {
      issues.push({
        code: `${subject.codePrefix}-invalid`,
        message:
          `${label}释放了未知自由度 ${describeReleaseValue(dof)}；` +
          '可用值：du/dv/dw（平动）、ru（扭转）、rv（绕局部 v 弯曲）、rw（绕局部 w 弯曲）',
      })
      continue
    }
    if (seen.has(dof)) {
      issues.push({
        code: `${subject.codePrefix}-duplicate`,
        message: `${label}重复释放了 ${dof}`,
      })
      continue
    }
    seen.add(dof)
    if (subject.dofs !== undefined && subject.dofs > 0 && RELEASE_DOF_INDEX[dof] >= subject.dofs) {
      issues.push({
        code: `${subject.codePrefix}-dof-unavailable`,
        message:
          `${label}释放了 ${dof}，但模型每结点只有 ${subject.dofs} 个自由度，` +
          '不存在该分量（frame3d 每端有 6 个：du/dv/dw 平动、ru/rv/rw 转动）。' +
          '请把 dofs 设为 6，或去掉该端释放。',
      })
    }
  }

  // 固定顺序输出：与输入顺序无关，等价模型才能得到同一 `inputHash`。
  const dofs = RELEASE_DOFS.filter((dof) => seen.has(dof))
  return { dofs, present, issues }
}

/**
 * 两端同时释放同名平动 / 扭转 → 机构。
 *
 * 只对**能落到 `frame3d` 的构件 / 单元**调用：非 frame 类型已经在别处报过
 * "类型不支持"，再报一条机构只会把用户引到错误的方向。
 */
export function releaseMechanismIssues(
  iDofs: readonly ReleaseDof[],
  jDofs: readonly ReleaseDof[],
  subject: Pick<ReleaseSubject, 'codePrefix' | 'subject'>,
): readonly ReleaseIssue[] {
  const issues: ReleaseIssue[] = []
  for (const dof of RELEASE_MECHANISM_DOFS) {
    if (!iDofs.includes(dof) || !jDofs.includes(dof)) continue
    issues.push({
      code: `${subject.codePrefix}-mechanism`,
      message:
        `${subject.subject} 的 i、j 两端都释放了 ${dof}：` +
        '两端同名平动（du/dv/dw）或扭转（ru）释放后，该方向两端都没有力边界，' +
        '单元内部构成机构（内核报 INVALID_MODEL 并拒绝求解）。' +
        '请只释放一端，或改用桁架单元 / 拆结点；两端弯曲释放（rv/rw）是允许的。',
    })
  }
  return issues
}

/** 把未知值写成可读文本：`JSON.stringify` 对循环引用/大整数可能抛，必须兜住。 */
function describeReleaseValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return '<无法格式化的值>'
  }
}
