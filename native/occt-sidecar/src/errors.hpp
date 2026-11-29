/**
 * sidecar 内部错误（C++）。
 *
 * 协议错误用 `SidecarError` 抛出，由 main 的 dispatch 统一转成
 * `{ok:false,error:{code,message}}`。不要把 OCCT 的裸异常直接送出去：
 * 它的类型/文本不稳定，客户端无法按 code 分支。
 */

#pragma once

#include <string>
#include <utility>

namespace bio::occt {

struct SidecarError {
  std::string code;
  std::string message;

  SidecarError(std::string errorCode, std::string errorMessage)
      : code(std::move(errorCode)), message(std::move(errorMessage)) {}
};

[[noreturn]] inline void fail(const std::string& code, const std::string& message) {
  throw SidecarError(code, message);
}

}  // namespace bio::occt
