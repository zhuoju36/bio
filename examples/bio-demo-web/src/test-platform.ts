/**
 * **仅测试用**的平台差异助手：把"Windows 上不成立的 POSIX 假设"收成一处。
 *
 * 这里只处理**软链接创建**这一件事，因为它是本仓库里唯一既被大量安全用例使用、
 * 又在 Windows 上语义/权限不同的系统调用。两条原则：
 *
 *  - 目录软链：Windows 用 `'junction'`（不是 `'dir'`）。junction 同样是 reparse
 *    point，Node 侧语义与 POSIX 目录软链等价——`lstat` 报 `isSymbolicLink()`、
 *    `readdir` 的 dirent 记为 link（不是目录）、`realpath` 解析到目标、删除只移除
 *    链接本身——但创建**不需要**管理员特权；`'dir'` 走 `CreateSymbolicLink`，
 *    要 SeCreateSymbolicLinkPrivilege（管理员）或开发者模式。
 *  - 文件软链：junction 只支持目录，无法替代；Windows 上创建文件软链需要管理员/
 *    开发者模式，**拿不到权限时显式 skip 并说明原因**，不静默改测别的、也不把
 *    用例伪装成通过。POSIX 上创建失败是真错误，原样抛出。
 *
 * 这些助手只被 `*.test.ts` import；不是产品 API。
 */

import { symlinkSync } from 'node:fs'
import { symlink as symlinkAsync } from 'node:fs/promises'
import type { TestContext } from 'node:test'

/**
 * 目录软链接的 `type`。POSIX 上 Node 忽略该参数，Windows 上用 junction 避免特权。
 *
 * 注意：junction 的 `target` 必须是绝对路径（Node 会自动规范成绝对路径，但调用方
 * 最好直接传绝对路径）。本仓库测试的目标全部来自 `mkdtemp`/`resolve`，满足该条件。
 */
export const DIRECTORY_LINK_TYPE: 'junction' | 'dir' =
  process.platform === 'win32' ? 'junction' : 'dir'

/** 创建文件软链缺少权限时的错误码（Windows `CreateSymbolicLink` 失败）。 */
function linkPermissionCode(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'EPERM' || code === 'EACCES' || code === 'UNKNOWN' ? code : undefined
}

const FILE_LINK_SKIP_REASON =
  'Windows 上创建文件符号链接需要管理员权限或开发者模式；本用例测的是"拒绝跟随软链接"，不是软链接创建本身'

/** 同步版：创建文件软链；Windows 无权限时 `t.skip` 并返回 false，调用方 `return`。 */
export function fileSymlinkOrSkip(t: TestContext, target: string, link: string): boolean {
  try {
    symlinkSync(target, link)
    return true
  } catch (error) {
    const code = linkPermissionCode(error)
    if (process.platform === 'win32' && code !== undefined) {
      t.skip(`${FILE_LINK_SKIP_REASON}（${code}）`)
      return false
    }
    throw error
  }
}

/** async 版：同上，供 `node:fs/promises` 的使用方。 */
export async function fileSymlinkOrSkipAsync(
  t: TestContext,
  target: string,
  link: string,
): Promise<boolean> {
  try {
    await symlinkAsync(target, link)
    return true
  } catch (error) {
    const code = linkPermissionCode(error)
    if (process.platform === 'win32' && code !== undefined) {
      t.skip(`${FILE_LINK_SKIP_REASON}（${code}）`)
      return false
    }
    throw error
  }
}
