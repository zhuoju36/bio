/**
 * 铝合金结构设计参数的**自有 sidecar**（按文档 guid 一个 JSON 文件）。
 *
 * ## 为什么不写进 `ProjectDocument`
 *
 * 任务书硬约束：禁用本插件后，基础结构的建模 / 分析 / 求解（P235 工作台、
 * P273 AI 运行时、P282 面构件）必须 100% 正常。把首选项 / 设计组 / 构件覆盖
 * 写进基础文档会带来两个后果：
 *
 *  1. 基础文档 schema 必须升版，旧读取方要么拒绝打开、要么忽略字段——
 *     而"忽略字段"会让同一份文档在两个 profile 下验算出不同结果；
 *  2. 禁用插件后这些字段变成无人理解的死数据，用户看不出"哪些数字曾经重要"。
 *
 * sidecar 把两者彻底分开：文档只描述**结构模型**（几何、截面、材料、荷载），
 * 设计参数是**设计工具的参数**，属于插件。
 *
 * ## 读写契约
 *
 * - 文件位置：`<DATA_DIR>/aluminum-design/<sanitized-guid>.json`；
 * - 读：缺文件 = 全默认（不是错误）；坏 JSON / 版本不符 / 字段畸形 =
 *   返回默认值 + **问题清单**，绝不抛异常（只读打开坏文件不能崩界面）；
 * - 写：先写 `<file>.tmp` 再 `rename`，避免半截文件；
 * - 文档 guid 变了就另起一个文件：宁可丢参数，也不把 A 项目的 Kx 套到 B 项目。
 *
 * `updatedAt` 只用于展示"上次保存"，不参与结果绑定（结果绑定看 `inputHash`）。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ALUMINUM_CODE_VERSION, ALUMINUM_SIDECAR_VERSION } from './types.ts'
import type { DesignGroup, AluminumSidecar } from './types.ts'
import {
  defaultPreferences,
  describe,
  validateGroup,
  validateMemberOverrides,
  validatePreferences,
} from './preferences.ts'

/** sidecar 子目录名（在 DATA_DIR 下）。 */
export const ALUMINUM_SIDECAR_DIR = 'aluminum-design'

/** 读 sidecar 的结果：永远可用 + 问题清单。 */
export interface SidecarReadResult {
  readonly sidecar: AluminumSidecar
  readonly issues: readonly string[]
  /** 文件是否存在（不存在 = 首次使用，正常路径）。 */
  readonly exists: boolean
}

/** 存储位置解析：只依赖注入的根目录，不读环境变量（测试可给临时目录）。 */
export interface SidecarStoreOptions {
  /** 数据根目录（通常是宿主的 `DATA_DIR`）。 */
  readonly dataDir: string
  /** 可选的 warning 出口（坏文件不只体现在 issues 里，也应进服务端日志）。 */
  readonly warn?: (message: string) => void
}

/** guid 只做文件名安全化：不改变大小写、不做哈希（人可直接找到对应文件）。 */
export function sidecarFileName(guid: string): string {
  const safe = guid.replace(/[^A-Za-z0-9_-]/g, '_')
  return `${safe}.json`
}

/** 一份 sidecar 的路径。 */
export function sidecarPath(dataDir: string, guid: string): string {
  return join(dataDir, ALUMINUM_SIDECAR_DIR, sidecarFileName(guid))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 空 sidecar：全默认。 */
export function emptySidecar(documentGuid: string, now = new Date().toISOString()): AluminumSidecar {
  return {
    formatVersion: ALUMINUM_SIDECAR_VERSION,
    documentGuid,
    preferences: defaultPreferences(),
    groups: [],
    memberOverrides: {},
    updatedAt: now,
  }
}

/**
 * 校验一份 sidecar 内容（不读文件，纯函数）。
 *
 * 与 `validate*` 的仓库契约一致：面对 `null` / 缺字段 / `NaN` / 未知枚举
 * 一律报问题并继续。
 */
export function validateSidecar(
  value: unknown,
  expectedGuid: string,
  now = new Date().toISOString(),
): { readonly sidecar: AluminumSidecar; readonly issues: readonly string[] } {
  const issues: string[] = []
  if (!isRecord(value)) {
    return {
      sidecar: emptySidecar(expectedGuid, now),
      issues: [`sidecar 顶层不是对象（${describe(value)}），已全部采用默认值`],
    }
  }
  if (value['formatVersion'] !== ALUMINUM_SIDECAR_VERSION) {
    return {
      sidecar: emptySidecar(expectedGuid, now),
      issues: [
        `sidecar formatVersion = ${describe(value['formatVersion'])}，本插件只认识 ` +
          `${ALUMINUM_SIDECAR_VERSION}；已按默认参数处理（旧文件不再复用，避免误读）`,
      ],
    }
  }
  const guid = value['documentGuid']
  if (typeof guid !== 'string' || guid.trim() === '') {
    issues.push(`sidecar.documentGuid 必须是非空字符串（实际 ${describe(guid)}），已绑定当前文档`)
  } else if (guid !== expectedGuid) {
    return {
      sidecar: emptySidecar(expectedGuid, now),
      issues: [
        `sidecar.documentGuid = ${JSON.stringify(guid)} 与当前文档 ${JSON.stringify(expectedGuid)} 不一致；` +
          '已按当前文档使用默认参数（不把别的项目参数套过来）',
      ],
    }
  }
  const preferences = validatePreferences(value['preferences'])
  issues.push(...preferences.issues.map((issue) => `sidecar.${issue}`))
  const groups: DesignGroup[] = []
  const rawGroups = value['groups']
  if (rawGroups === undefined) {
    issues.push('sidecar.groups 缺省，已按空设计组处理')
  } else if (!Array.isArray(rawGroups)) {
    issues.push(`sidecar.groups 不是数组（${describe(rawGroups)}），已按空设计组处理`)
  } else {
    for (const [index, raw] of rawGroups.entries()) {
      const group = validateGroup(raw, index, issues)
      if (group !== null) groups.push(group)
    }
  }
  const overrides = validateMemberOverrides(value['memberOverrides'])
  issues.push(...overrides.issues.map((issue) => `sidecar.${issue}`))
  const updatedAt =
    typeof value['updatedAt'] === 'string' && value['updatedAt'] !== '' ? value['updatedAt'] : now
  return {
    sidecar: {
      formatVersion: ALUMINUM_SIDECAR_VERSION,
      documentGuid: expectedGuid,
      preferences: preferences.value,
      groups,
      memberOverrides: overrides.value,
      updatedAt,
    },
    issues,
  }
}

/** 读一份 sidecar；坏文件不抛异常。 */
export function readSidecar(documentGuid: string, options: SidecarStoreOptions): SidecarReadResult {
  const path = sidecarPath(options.dataDir, documentGuid)
  const now = new Date().toISOString()
  if (!existsSync(path)) {
    return { sidecar: emptySidecar(documentGuid, now), issues: [], exists: false }
  }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    const message = `读取 ${path} 失败（${error instanceof Error ? error.message : String(error)}）；已按默认参数处理`
    options.warn?.(message)
    return { sidecar: emptySidecar(documentGuid, now), issues: [message], exists: true }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    const message = `${path} 不是合法 JSON；已按默认参数处理（下次保存会覆盖它）`
    options.warn?.(message)
    return { sidecar: emptySidecar(documentGuid, now), issues: [message], exists: true }
  }
  const validated = validateSidecar(parsed, documentGuid, now)
  if (validated.issues.length > 0) {
    options.warn?.(`${path} 有 ${validated.issues.length} 个问题：${validated.issues.join('；')}`)
  }
  return { sidecar: validated.sidecar, issues: validated.issues, exists: true }
}

/** 写一份 sidecar（原子替换）；IO 失败抛出可操作错误。 */
export function writeSidecar(
  sidecar: AluminumSidecar,
  options: SidecarStoreOptions,
  now = new Date().toISOString(),
): AluminumSidecar {
  const dir = join(options.dataDir, ALUMINUM_SIDECAR_DIR)
  const path = sidecarPath(options.dataDir, sidecar.documentGuid)
  const payload: AluminumSidecar = {
    ...sidecar,
    formatVersion: ALUMINUM_SIDECAR_VERSION,
    preferences: { ...sidecar.preferences, codeVersion: ALUMINUM_CODE_VERSION },
    updatedAt: now,
  }
  try {
    mkdirSync(dir, { recursive: true })
    const tmp = `${path}.tmp`
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    renameSync(tmp, path)
  } catch (error) {
    throw new Error(
      `保存铝合金结构设计参数失败（${path}）：${error instanceof Error ? error.message : String(error)}。` +
        '请检查数据目录是否可写；参数未保存，内存里的值仍然有效。',
    )
  }
  return payload
}
