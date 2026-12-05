/**
 * `--write-brep-json`：中性 Brep JSON → ON_Brep → `.3dm` 写回。
 *
 * 与读路径（`RunSidecarCli`）完全独立：只在 main 里按参数分流，旧
 * `3dm-sidecar <file.3dm>` / `--breps` 的行为与输出逐字节不变。
 */

#pragma once

namespace bio3dm {

/**
 * 运行一次写回：解析 JSON（`bio-geom` 文档或 3dm sidecar Brep 行），重建
 * ON_Brep，写出 3dm。
 *
 * @return 进程退出码（0 成功；2 参数/解析/构造/写入失败）
 */
int RunWriteBrepCli(int argc, char** argv);

}  // namespace bio3dm
