/**
 * 协议边界的 base64 编解码（K3）。
 *
 * 为什么单独成头：`meshToBrep` 的 BRep 字节与 K3 的 body 导入/导出/STL 都走
 * 同一条"二进制 → JSON 字符串"边界。编码逻辑只应有一份，否则两边对填充/
 * 字符集的处理迟早漂移；解码必须严格（长度/字符集/填充），不能把坏输入悄悄
 * 截断成半截 B-Rep。
 */

#pragma once

#include "errors.hpp"

#include <cstddef>
#include <cstdint>
#include <string>

namespace bio::occt {

/** 标准 base64（带 `=` 填充；不是 URL-safe）。 */
inline std::string base64Encode(const std::string& bytes) {
  static constexpr char kTable[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string encoded;
  encoded.reserve(((bytes.size() + 2) / 3) * 4);
  std::size_t index = 0;
  while (index + 2 < bytes.size()) {
    const auto b0 = static_cast<unsigned char>(bytes[index]);
    const auto b1 = static_cast<unsigned char>(bytes[index + 1]);
    const auto b2 = static_cast<unsigned char>(bytes[index + 2]);
    encoded.push_back(kTable[b0 >> 2]);
    encoded.push_back(kTable[((b0 & 0x03) << 4) | (b1 >> 4)]);
    encoded.push_back(kTable[((b1 & 0x0f) << 2) | (b2 >> 6)]);
    encoded.push_back(kTable[b2 & 0x3f]);
    index += 3;
  }
  const std::size_t rest = bytes.size() - index;
  if (rest == 1) {
    const auto b0 = static_cast<unsigned char>(bytes[index]);
    encoded.push_back(kTable[b0 >> 2]);
    encoded.push_back(kTable[(b0 & 0x03) << 4]);
    encoded.append("==");
  } else if (rest == 2) {
    const auto b0 = static_cast<unsigned char>(bytes[index]);
    const auto b1 = static_cast<unsigned char>(bytes[index + 1]);
    encoded.push_back(kTable[b0 >> 2]);
    encoded.push_back(kTable[((b0 & 0x03) << 4) | (b1 >> 4)]);
    encoded.push_back(kTable[(b1 & 0x0f) << 2]);
    encoded.push_back('=');
  }
  return encoded;
}

namespace detail {

inline int base64Value(char character) {
  if (character >= 'A' && character <= 'Z') return character - 'A';
  if (character >= 'a' && character <= 'z') return character - 'a' + 26;
  if (character >= '0' && character <= '9') return character - '0' + 52;
  if (character == '+') return 62;
  if (character == '/') return 63;
  return -1;
}

}  // namespace detail

/**
 * 严格 base64 解码。
 *
 * 拒绝：空串、长度不是 4 的倍数、非法字符、`=` 出现在非尾部、尾部填充形状
 * 不合法（`a===` / `==ab` 之类）。失败走 `sidecar-invalid-parameter`，让
 * 客户端收到的是参数问题而不是半截几何。
 */
inline std::string base64Decode(const std::string& text) {
  if (text.empty()) {
    fail("sidecar-invalid-parameter", "bytesBase64 不能为空。");
  }
  if (text.size() % 4 != 0) {
    fail("sidecar-invalid-parameter",
         "bytesBase64 长度必须是 4 的倍数（收到 " + std::to_string(text.size()) + "）。");
  }
  const std::size_t groups = text.size() / 4;
  std::string decoded;
  decoded.reserve(groups * 3);
  for (std::size_t group = 0; group < groups; ++group) {
    const std::size_t base = group * 4;
    const bool last = group + 1 == groups;
    std::string chunk = text.substr(base, 4);
    if (chunk[0] == '=' || chunk[1] == '=') {
      fail("sidecar-invalid-parameter", "bytesBase64 的 `=` 只能出现在尾部。");
    }
    int padding = 0;
    if (chunk[2] == '=') padding = 2;
    else if (chunk[3] == '=') padding = 1;
    if (!last && padding != 0) {
      fail("sidecar-invalid-parameter", "bytesBase64 的 `=` 填充只允许出现在最后一组。");
    }
    if (padding == 2 && chunk[3] != '=') {
      fail("sidecar-invalid-parameter", "bytesBase64 的填充形状非法（`x===`）。");
    }
    int values[4] = {0, 0, 0, 0};
    for (int index = 0; index < 4; ++index) {
      const char character = chunk[static_cast<std::size_t>(index)];
      if (character == '=') {
        values[index] = 0;
        continue;
      }
      const int value = detail::base64Value(character);
      if (value < 0) {
        fail("sidecar-invalid-parameter",
             std::string("bytesBase64 含非法字符：") + character + "。");
      }
      values[index] = value;
    }
    const std::uint32_t packed = (static_cast<std::uint32_t>(values[0]) << 18) |
                                 (static_cast<std::uint32_t>(values[1]) << 12) |
                                 (static_cast<std::uint32_t>(values[2]) << 6) |
                                 static_cast<std::uint32_t>(values[3]);
    decoded.push_back(static_cast<char>((packed >> 16) & 0xff));
    if (padding < 2) decoded.push_back(static_cast<char>((packed >> 8) & 0xff));
    if (padding < 1) decoded.push_back(static_cast<char>(packed & 0xff));
  }
  if (decoded.empty()) {
    fail("sidecar-invalid-parameter", "bytesBase64 解码后为空字节。");
  }
  return decoded;
}

}  // namespace bio::occt
