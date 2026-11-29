/**
 * bio-occt-sidecar 入口（K2）。
 *
 * stdout 只走 NDJSON 协议；任何日志/错误都通过协议 error 或 stderr。主循环
 * 在 `sidecar.cpp`，这里只负责进程级设置。
 */

#include "sidecar.hpp"

#include <csignal>

int main() {
  // 父进程关闭管道时不要被 SIGPIPE 直接杀掉：让写入失败走正常错误路径。
  std::signal(SIGPIPE, SIG_IGN);
  return bio::occt::runSidecar();
}
