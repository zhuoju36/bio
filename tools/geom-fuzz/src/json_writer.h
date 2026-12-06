// 极简 JSON 写出器（生成 expected-metrics.json 用）。
//
// 为什么不用第三方库：整个工具只写不读、结构简单（对象/数组/字符串/数字），
// 一个 150 行的带缩进写出器足够了；引第三方 JSON 反而给 C++ 构建增加依赖。
// 数字一律用 17 位有效数字输出，让 f64 的 round-trip 精确（这也是 geom-rs
// 侧 serde_json 启用 float_roundtrip 的原因）。

#pragma once

#include <cstdio>
#include <string>
#include <vector>

namespace gf {

class JsonWriter {
 public:
  std::string Take() { return std::move(out_); }

  void BeginObject() {
    BeforeValue();
    out_ += '{';
    stack_.push_back({true, true});
  }
  void EndObject() {
    const bool empty = stack_.back().first;
    stack_.pop_back();
    if (!empty) Newline();
    out_ += '}';
  }
  void BeginArray() {
    BeforeValue();
    out_ += '[';
    stack_.push_back({true, false});
  }
  void EndArray() {
    const bool empty = stack_.back().first;
    stack_.pop_back();
    if (!empty) Newline();
    out_ += ']';
  }

  void Key(const char* key) {
    BeforeValue();
    AppendEscaped(key);
    out_ += ": ";
    // 冒号后面等真正的值写进来；值由 BeforeValue 决定是否加逗号。
    stack_.back().first = false;
    pending_value_ = true;
  }

  void String(const std::string& value) {
    BeforeValue();
    AppendEscaped(value);
  }
  void Number(double value) {
    BeforeValue();
    if (!(value == value) || value == value / 0.0 || value == -value / 0.0) {
      out_ += "null";  // NaN/Inf 不是合法 JSON；对拍里出现就是 bug，写 null 显式暴露
    } else {
      char buffer[64];
      std::snprintf(buffer, sizeof(buffer), "%.17g", value);
      out_ += buffer;
    }
  }
  void Bool(bool value) {
    BeforeValue();
    out_ += value ? "true" : "false";
  }
  void Null() {
    BeforeValue();
    out_ += "null";
  }
  /// 直接拼一段已经校验过的原始 JSON（几何片段）。
  void Raw(const std::string& raw) {
    BeforeValue();
    out_ += raw;
  }

 private:
  struct Level {
    bool first;   // 下一个元素是否是本层第一个
    bool object;  // true=对象 false=数组
  };

  void BeforeValue() {
    if (pending_value_) {
      pending_value_ = false;
      return;  // Key() 已经处理过逗号/缩进
    }
    if (stack_.empty()) return;
    Level& level = stack_.back();
    if (!level.first) out_ += ',';
    level.first = false;
    Newline();
  }

  void Newline() {
    out_ += '\n';
    out_.append(static_cast<size_t>(stack_.size()) * 2, ' ');
  }

  void AppendEscaped(const std::string& value) {
    out_.push_back('"');
    for (unsigned char character : value) {
      switch (character) {
        case '"': out_ += "\\\""; break;
        case '\\': out_ += "\\\\"; break;
        case '\b': out_ += "\\b"; break;
        case '\f': out_ += "\\f"; break;
        case '\n': out_ += "\\n"; break;
        case '\r': out_ += "\\r"; break;
        case '\t': out_ += "\\t"; break;
        default:
          if (character < 0x20) {
            char buffer[8];
            std::snprintf(buffer, sizeof(buffer), "\\u%04x", character);
            out_ += buffer;
          } else {
            out_.push_back(static_cast<char>(character));
          }
      }
    }
    out_.push_back('"');
  }

  std::string out_;
  std::vector<Level> stack_;
  bool pending_value_ = false;
};

}  // namespace gf
