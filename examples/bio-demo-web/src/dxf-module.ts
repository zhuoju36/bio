/**
 * DXF 内核（draft-rs 的 `draft_io.js`）的路径解析与**可操作失败文案**。
 *
 * 导入（P6.1）与导出（P6.4）用的是同一个 wasm 产物：导入走 `read_drawing`、
 * 导出走 `write_dxf`。路径规则、错误码与"怎么构建 / 怎么配"的说明必须只有
 * 一份——两处各写一份，用户迟早会看到一条只在一侧修好的指引。
 *
 * 优先级：`DXF_MODULE` → `DRAFT_MODULE`（CAD / 导入插件已经在用后者）。
 * **不 import 模块**：只回答"路径存在、是绝对路径、是普通 .js 文件吗"，
 * 真正的加载失败（产物损坏 / 缺 write_dxf）由各自的使用点报告。
 */

import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

/** 主环境变量：DXF 内核（draft-rs 的 `draft_io.js`）。 */
export const DXF_MODULE_ENV = 'DXF_MODULE'

/** 兼容回退：CAD 插件已经在用的 draft 内核变量。 */
export const DXF_MODULE_FALLBACK_ENV = 'DRAFT_MODULE'

/** 内核不可用：HTTP 503 + 可操作文案。 */
export interface DxfModuleFailure {
  readonly ok: false
  readonly code: 'dxf-module-missing' | 'dxf-module-unreadable'
  readonly message: string
}

/** 内核可用：`path` 是调用方给出的绝对路径（不解析符号链接）。 */
export interface DxfModuleResolved {
  readonly ok: true
  readonly path: string
  /** 命中的环境变量名（错误排查 / 日志用）。 */
  readonly source: typeof DXF_MODULE_ENV | typeof DXF_MODULE_FALLBACK_ENV
}

export type DxfModuleResolution = DxfModuleResolved | DxfModuleFailure

/** 空串与纯空白都视为"未设置"。 */
function normalize(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * 解析并校验内核路径。
 *
 * 不读插件配置（manifest 的 `config.draftModule`）：那是 CAD 插件自己的事；
 * 这里只处理部署方的环境变量，与 P6.1 的口径一致。
 */
export function resolveDxfModule(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DxfModuleResolution {
  const dxf = normalize(env[DXF_MODULE_ENV])
  const draft = normalize(env[DXF_MODULE_FALLBACK_ENV])
  const chosen = dxf ?? draft
  if (chosen === undefined) {
    return {
      ok: false,
      code: 'dxf-module-missing',
      message:
        '未配置 DXF 解析组件：请安装图纸 Bundle 自带的 DXF 解析组件（draft_io.js）。' +
        '该组件只影响「导入 DXF / 导出 DXF」这两条命令，结构工作台的其余功能不受影响。',
    }
  }
  const name = dxf !== undefined ? DXF_MODULE_ENV : DXF_MODULE_FALLBACK_ENV
  if (!isAbsolute(chosen)) {
    return {
      ok: false,
      code: 'dxf-module-unreadable',
      message:
        `图纸解析组件配置无效：${chosen} 不是绝对路径，重启后可能指向别处。` +
        '请检查配置后重试。',
    }
  }
  if (!existsSync(chosen) || !statSync(chosen).isFile()) {
    return {
      ok: false,
      code: 'dxf-module-missing',
      message:
        `找不到 DXF 解析组件文件：${chosen}。` +
        '请重新安装图纸 Bundle，或联系管理员完成安装；结构工作台的其余功能不受影响。',
    }
  }
  return { ok: true, path: chosen, source: name }
}
