/** sidecar 主流程声明；main.cpp 只负责 OpenNURBS 全局初始化和退出码。 */

#pragma once

namespace bio3dm {

/** 运行一次 3dm → NDJSON 导入；返回进程退出码（0 成功，2 硬失败）。 */
int RunSidecarCli(int argc, char** argv);

}  // namespace bio3dm
