/**
 * bio-occt-sidecar 入口（K2）。
 *
 * stdout 只走 NDJSON 协议；任何日志/错误都通过协议 error 或 stderr。主循环
 * 在 `sidecar.cpp`，这里只负责进程级设置。
 */

#include "sidecar.hpp"

#include <Message.hxx>
#include <Message_PrinterOStream.hxx>

#include <csignal>

int main() {
  // 父进程关闭管道时不要被 SIGPIPE 直接杀掉：让写入失败走正常错误路径。
  std::signal(SIGPIPE, SIG_IGN);
  // OCCT 的默认消息打印器写 std::cout。sidecar 的 stdout 是 NDJSON 协议，
  // 任何警告文本混进去都会让客户端把整行解析失败（P305 的 MakeFilling 在
  // 边界 wire 不完整时会打印 "WireFromList..." 警告）。这里移除默认打印器：
  // 真实错误仍通过 Standard_Failure 异常/协议 error 返回，警告不污染协议通道。
  Message::DefaultMessenger()->RemovePrinters(STANDARD_TYPE(Message_PrinterOStream));
  return bio::occt::runSidecar();
}
