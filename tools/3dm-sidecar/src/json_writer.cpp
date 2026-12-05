#include "json_writer.h"

#include <charconv>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <system_error>

namespace bio3dm {

namespace {

/**
 * 把单个 UTF-8 码点转义后追加。
 *
 * 不按字节盲目转义：控制字符在 UTF-8 里都是单字节（0x00–0x1F），逐字节判断
 * 就够；其余字节（含中文的三字节序列）原样保留，避免把合法 UTF-8 拆坏。
 */
void AppendEscapedByte(std::string& out, unsigned char byte) {
  switch (byte) {
    case '"':
      out += "\\\"";
      return;
    case '\\':
      out += "\\\\";
      return;
    case '\b':
      out += "\\b";
      return;
    case '\f':
      out += "\\f";
      return;
    case '\n':
      out += "\\n";
      return;
    case '\r':
      out += "\\r";
      return;
    case '\t':
      out += "\\t";
      return;
    default:
      break;
  }
  if (byte < 0x20) {
    // 其余控制字符用 \u00XX；JSON 不允许裸控制字符。
    char buffer[8];
    std::snprintf(buffer, sizeof(buffer), "\\u%04X", static_cast<unsigned int>(byte));
    out += buffer;
    return;
  }
  out += static_cast<char>(byte);
}

}  // namespace

void AppendJsonEscaped(std::string& out, const std::string& utf8) {
  for (const unsigned char byte : utf8) AppendEscapedByte(out, byte);
}

void AppendKey(std::string& out, const char* key) {
  // 行首是 '{'（或数组里的 '{'）时不补逗号；显式写了逗号（P362 的复杂嵌套
  // 结构为了可读性会先 out += ','）时也不再补第二个——JSON 里不会有两个连续
  // 逗号，容忍它比要求每个调用点记住"AppendKey 会自己加逗号"更稳。
  if (!out.empty() && out.back() != '{' && out.back() != '[' && out.back() != ',') {
    out += ',';
  }
  out += '"';
  AppendJsonEscaped(out, key);
  out += "\":";
}

void AppendString(std::string& out, const std::string& utf8) {
  out += '"';
  AppendJsonEscaped(out, utf8);
  out += '"';
}

void AppendNumber(std::string& out, double value) {
  if (!std::isfinite(value)) {
    out += "null";
    return;
  }
  char buffer[32];
  const auto result = std::to_chars(buffer, buffer + sizeof(buffer), value);
  if (result.ec == std::errc()) {
    out.append(buffer, result.ptr);
    return;
  }
  // 理论上不会走到这里（缓冲区足够）；保留一个不会输出空值的兜底。
  char fallback[64];
  const int length = std::snprintf(fallback, sizeof(fallback), "%.17g", value);
  if (length > 0) out.append(fallback, static_cast<std::size_t>(length));
}

void AppendInteger(std::string& out, long long value) {
  char buffer[32];
  const auto result = std::to_chars(buffer, buffer + sizeof(buffer), value);
  if (result.ec == std::errc()) {
    out.append(buffer, result.ptr);
    return;
  }
  char fallback[32];
  const int length = std::snprintf(fallback, sizeof(fallback), "%lld", value);
  if (length > 0) out.append(fallback, static_cast<std::size_t>(length));
}

void AppendBoolean(std::string& out, bool value) {
  out += value ? "true" : "false";
}

void AppendNull(std::string& out) { out += "null"; }

void AppendNumberField(std::string& out, const char* key, double value) {
  AppendKey(out, key);
  AppendNumber(out, value);
}

void AppendIntegerField(std::string& out, const char* key, long long value) {
  AppendKey(out, key);
  AppendInteger(out, value);
}

void AppendBoolField(std::string& out, const char* key, bool value) {
  AppendKey(out, key);
  AppendBoolean(out, value);
}

void AppendStringField(std::string& out, const char* key, const std::string& value) {
  AppendKey(out, key);
  AppendString(out, value);
}

void AppendNullField(std::string& out, const char* key) {
  AppendKey(out, key);
  AppendNull(out);
}

}  // namespace bio3dm
