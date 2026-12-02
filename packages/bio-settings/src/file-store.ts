import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Json } from './json.ts'
import type { SettingsStore } from './types.ts'

/**
 * 文件存储：每个命名空间一个 JSON 文件。
 *
 * 布局（ADR-0012 §七：设置是实例数据，不是仓库内容）：
 *
 * ```
 * <dataDir>/settings/<ns>.json
 * ```
 *
 * 写入走**临时文件 + 改名**：直接覆盖原文件时，进程在中途退出会留下
 * 半个 JSON，下次启动整个命名空间的设置就读不出来了。
 */
export function createFileStore(dataDir: string): SettingsStore {
  const dir = join(dataDir, 'settings')
  const pathOf = (ns: string): string => {
    // 只拦真正的路径穿越：分隔符、控制字符、`.` / `..`。
    // 中文等非 ASCII 字符在现代文件系统上完全安全，不该被误拒。
    if (ns === '' || ns === '.' || ns === '..' || /[\/\\\0]/.test(ns)) {
      throw new Error(`命名空间 ${JSON.stringify(ns)} 含有不安全的字符，拒绝落盘`)
    }
    return join(dir, `${ns}.json`)
  }

  return {
    async read(ns) {
      try {
        const text = await readFile(pathOf(ns), 'utf8')
        return JSON.parse(text) as Record<string, Json>
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
    },

    async write(ns, value) {
      await mkdir(dir, { recursive: true })
      const target = pathOf(ns)
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify(value, null, 2), 'utf8')
        await rename(temporary, target)
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {})
        throw error
      }
    },

    async remove(ns) {
      try {
        await rm(pathOf(ns))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
    },
  }
}
