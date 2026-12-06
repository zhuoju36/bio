/**
 * `3dm-sidecar` 的入口（C++ / OpenNURBS）。
 *
 * 调用方式与 Python 版完全一致：`3dm-sidecar <path/to/model.3dm>`；stdout 逐行
 * NDJSON，stderr 只留给日志（当前不写），退出码非 0 表示硬失败。
 *
 * 为什么用独立可执行文件而不是 Node native addon：3dm 解析是同步 CPU 活，
 * 放进 Node 事件循环会阻塞 HTTP；子进程还能在超时后 SIGKILL（Node 客户端已
 * 这么做），崩了也不会带走服务进程。
 */

#include <cstdio>
#include <string>

#include "opennurbs.h"

#include "import.h"
#include "write_brep.h"
#include "write_doc.h"

int main(int argc, char** argv) {
  // 1 MiB 全缓冲，减少 1.73 GiB 文件逐行 flush 的系统调用；每行仍会 flush，
  // 因为 Node 侧要边读边映射。
  std::setvbuf(stdout, nullptr, _IOFBF, 1 << 20);

  // OpenNURBS 要求全局 Begin/End 包住所有使用；不调用会导致部分静态表未初始化。
  ON::Begin();
  // 默认 ON_Error 在 release 构建里已经静默；显式关掉，防止构建配置变化后
  // OpenNURBS 的诊断 printf 写进 stdout、冲坏 NDJSON。
  ON_EnableDebugErrorMessage(0);

  // 写回模式独立分流：旧读路径（3dm → NDJSON）完全不受影响。
  bool write_brep_mode = false;
  bool write_doc_mode = false;
  for (int index = 1; index < argc; ++index) {
    if (argv[index] == nullptr) continue;
    const std::string argument = argv[index];
    if (argument == "--write-brep-json" ||
        argument.rfind("--write-brep-json=", 0) == 0) {
      write_brep_mode = true;
    } else if (argument == "--write-doc" ||
               argument.rfind("--write-doc=", 0) == 0) {
      write_doc_mode = true;
    }
  }
  int exit_code = 0;
  if (write_doc_mode) {
    exit_code = bio3dm::RunWriteDocCli(argc, argv);
  } else if (write_brep_mode) {
    exit_code = bio3dm::RunWriteBrepCli(argc, argv);
  } else {
    exit_code = bio3dm::RunSidecarCli(argc, argv);
  }

  ON::End();
  return exit_code;
}
