#include "json_parser.h"

#include <charconv>
#include <cmath>
#include <cstdint>
#include <system_error>

namespace bio3dm {

const JsonValue* JsonValue::Find(const std::string& key) const {
  if (type != Type::Object) return nullptr;
  for (const auto& member : members) {
    if (member.first == key) return &member.second;
  }
  return nullptr;
}

namespace {

/** 解析深度上限：几何 JSON 很浅（< 32 层），256 足够且能挡住恶意输入。 */
constexpr int kMaxDepth = 256;

void AppendUtf8(std::string& out, std::uint32_t code_point) {
  if (code_point <= 0x7F) {
    out += static_cast<char>(code_point);
  } else if (code_point <= 0x7FF) {
    out += static_cast<char>(0xC0 | (code_point >> 6));
    out += static_cast<char>(0x80 | (code_point & 0x3F));
  } else if (code_point <= 0xFFFF) {
    out += static_cast<char>(0xE0 | (code_point >> 12));
    out += static_cast<char>(0x80 | ((code_point >> 6) & 0x3F));
    out += static_cast<char>(0x80 | (code_point & 0x3F));
  } else {
    out += static_cast<char>(0xF0 | (code_point >> 18));
    out += static_cast<char>(0x80 | ((code_point >> 12) & 0x3F));
    out += static_cast<char>(0x80 | ((code_point >> 6) & 0x3F));
    out += static_cast<char>(0x80 | (code_point & 0x3F));
  }
}

/** 递归下降解析器；一次解析只产生一条错误（首个错误）。 */
class Parser {
 public:
  explicit Parser(const std::string& text) : text_(text) {}

  bool Parse(JsonValue& out, std::string& error) {
    // UTF-8 BOM 在 Windows 工具写出的文件里很常见，直接跳过。
    if (text_.size() >= 3 && static_cast<unsigned char>(text_[0]) == 0xEF &&
        static_cast<unsigned char>(text_[1]) == 0xBB &&
        static_cast<unsigned char>(text_[2]) == 0xBF) {
      pos_ = 3;
    }
    SkipWhitespace();
    if (pos_ >= text_.size()) {
      error = "输入为空（没有 JSON 值）";
      return false;
    }
    if (!ParseValue(out, 0)) {
      error = error_;
      return false;
    }
    SkipWhitespace();
    if (pos_ != text_.size()) {
      Fail("JSON 值之后还有多余内容");
      error = error_;
      return false;
    }
    return true;
  }

 private:
  bool Fail(const std::string& message) {
    if (!error_.empty()) return false;
    error_ = "offset " + std::to_string(pos_) + "：" + message;
    return false;
  }

  void SkipWhitespace() {
    while (pos_ < text_.size()) {
      const char c = text_[pos_];
      if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
        ++pos_;
      } else {
        break;
      }
    }
  }

  char Peek() const { return pos_ < text_.size() ? text_[pos_] : '\0'; }

  bool ParseValue(JsonValue& out, int depth) {
    if (depth > kMaxDepth) {
      return Fail("JSON 嵌套过深（超过 256 层）");
    }
    SkipWhitespace();
    if (pos_ >= text_.size()) return Fail("期望 JSON 值，但输入已结束");
    switch (text_[pos_]) {
      case '{':
        return ParseObject(out, depth);
      case '[':
        return ParseArray(out, depth);
      case '"':
        out.type = JsonValue::Type::String;
        return ParseString(out.text);
      case 't':
        out.type = JsonValue::Type::Bool;
        out.boolean = true;
        return ParseLiteral("true");
      case 'f':
        out.type = JsonValue::Type::Bool;
        out.boolean = false;
        return ParseLiteral("false");
      case 'n':
        out.type = JsonValue::Type::Null;
        return ParseLiteral("null");
      default:
        if (text_[pos_] == '-' || (text_[pos_] >= '0' && text_[pos_] <= '9')) {
          return ParseNumber(out);
        }
        return Fail("无法识别的 JSON 值起始字符");
    }
  }

  bool ParseLiteral(const char* literal) {
    const std::size_t length = std::char_traits<char>::length(literal);
    if (text_.compare(pos_, length, literal) != 0) {
      return Fail(std::string("期望字面量 ") + literal);
    }
    pos_ += length;
    return true;
  }

  bool ParseHex4(std::uint32_t& value) {
    if (pos_ + 4 > text_.size()) return Fail("\\u 转义不足 4 位十六进制");
    value = 0;
    for (int i = 0; i < 4; ++i) {
      const char c = text_[pos_ + static_cast<std::size_t>(i)];
      std::uint32_t digit = 0;
      if (c >= '0' && c <= '9') {
        digit = static_cast<std::uint32_t>(c - '0');
      } else if (c >= 'a' && c <= 'f') {
        digit = static_cast<std::uint32_t>(c - 'a' + 10);
      } else if (c >= 'A' && c <= 'F') {
        digit = static_cast<std::uint32_t>(c - 'A' + 10);
      } else {
        return Fail("\\u 转义中出现非十六进制字符");
      }
      value = value * 16 + digit;
    }
    pos_ += 4;
    return true;
  }

  bool ParseString(std::string& out) {
    out.clear();
    ++pos_;  // 跳过起始引号
    while (true) {
      if (pos_ >= text_.size()) return Fail("字符串没有闭合引号");
      const unsigned char byte = static_cast<unsigned char>(text_[pos_]);
      if (byte == '"') {
        ++pos_;
        return true;
      }
      if (byte == '\\') {
        ++pos_;
        if (pos_ >= text_.size()) return Fail("字符串转义不完整");
        const char escape = text_[pos_++];
        switch (escape) {
          case '"':
            out += '"';
            break;
          case '\\':
            out += '\\';
            break;
          case '/':
            out += '/';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case 'n':
            out += '\n';
            break;
          case 'r':
            out += '\r';
            break;
          case 't':
            out += '\t';
            break;
          case 'u': {
            std::uint32_t code_point = 0;
            if (!ParseHex4(code_point)) return false;
            if (code_point >= 0xD800 && code_point <= 0xDBFF) {
              // 高代理项：必须紧跟一个低代理项，否则无法编码成 UTF-8。
              if (pos_ + 2 > text_.size() || text_[pos_] != '\\' || text_[pos_ + 1] != 'u') {
                return Fail("\\u 高代理项后缺少低代理项");
              }
              pos_ += 2;
              std::uint32_t low = 0;
              if (!ParseHex4(low)) return false;
              if (low < 0xDC00 || low > 0xDFFF) {
                return Fail("\\u 低代理项不在 0xDC00–0xDFFF 范围");
              }
              code_point = 0x10000 + ((code_point - 0xD800) << 10) + (low - 0xDC00);
            } else if (code_point >= 0xDC00 && code_point <= 0xDFFF) {
              return Fail("\\u 出现孤立的低代理项");
            }
            AppendUtf8(out, code_point);
            break;
          }
          default:
            return Fail("未知的字符串转义");
        }
        continue;
      }
      if (byte < 0x20) {
        return Fail("字符串中出现未转义的控制字符");
      }
      out += static_cast<char>(byte);
      ++pos_;
    }
  }

  bool ParseNumber(JsonValue& out) {
    const std::size_t start = pos_;
    if (Peek() == '-') ++pos_;
    if (pos_ >= text_.size()) return Fail("数字缺少整数部分");
    if (Peek() == '0') {
      ++pos_;
      if (Peek() >= '0' && Peek() <= '9') {
        return Fail("数字不允许前导 0");
      }
    } else if (Peek() >= '1' && Peek() <= '9') {
      while (Peek() >= '0' && Peek() <= '9') ++pos_;
    } else {
      return Fail("数字缺少整数部分");
    }
    if (Peek() == '.') {
      ++pos_;
      if (!(Peek() >= '0' && Peek() <= '9')) return Fail("小数点后缺少数字");
      while (Peek() >= '0' && Peek() <= '9') ++pos_;
    }
    if (Peek() == 'e' || Peek() == 'E') {
      ++pos_;
      if (Peek() == '+' || Peek() == '-') ++pos_;
      if (!(Peek() >= '0' && Peek() <= '9')) return Fail("指数部分缺少数字");
      while (Peek() >= '0' && Peek() <= '9') ++pos_;
    }
    const char* begin = text_.data() + start;
    const char* end = text_.data() + pos_;
    double value = 0.0;
    const auto result = std::from_chars(begin, end, value);
    if (result.ec != std::errc() || result.ptr != end) {
      return Fail("数字超出 double 可表示范围或格式非法");
    }
    if (!std::isfinite(value)) {
      return Fail("数字不是有限值");
    }
    out.type = JsonValue::Type::Number;
    out.number = value;
    return true;
  }

  bool ParseArray(JsonValue& out, int depth) {
    out.type = JsonValue::Type::Array;
    ++pos_;  // '['
    SkipWhitespace();
    if (Peek() == ']') {
      ++pos_;
      return true;
    }
    while (true) {
      JsonValue item;
      if (!ParseValue(item, depth + 1)) return false;
      out.items.push_back(std::move(item));
      SkipWhitespace();
      if (Peek() == ',') {
        ++pos_;
        SkipWhitespace();
        if (Peek() == ']') return Fail("数组末尾不允许出现逗号");
        continue;
      }
      if (Peek() == ']') {
        ++pos_;
        return true;
      }
      return Fail("数组元素之间期望逗号或右方括号");
    }
  }

  bool ParseObject(JsonValue& out, int depth) {
    out.type = JsonValue::Type::Object;
    ++pos_;  // '{'
    SkipWhitespace();
    if (Peek() == '}') {
      ++pos_;
      return true;
    }
    while (true) {
      SkipWhitespace();
      if (Peek() != '"') return Fail("对象的键必须是字符串");
      std::string key;
      if (!ParseString(key)) return false;
      for (const auto& member : out.members) {
        if (member.first == key) return Fail("对象中出现重复键 \"" + key + "\"");
      }
      SkipWhitespace();
      if (Peek() != ':') return Fail("对象键之后期望冒号");
      ++pos_;
      JsonValue value;
      if (!ParseValue(value, depth + 1)) return false;
      out.members.emplace_back(std::move(key), std::move(value));
      SkipWhitespace();
      if (Peek() == ',') {
        ++pos_;
        SkipWhitespace();
        if (Peek() == '}') return Fail("对象末尾不允许出现逗号");
        continue;
      }
      if (Peek() == '}') {
        ++pos_;
        return true;
      }
      return Fail("对象成员之间期望逗号或右花括号");
    }
  }

  const std::string& text_;
  std::size_t pos_ = 0;
  std::string error_;
};

}  // namespace

bool ParseJson(const std::string& text, JsonValue& out, std::string& error) {
  out = JsonValue();
  Parser parser(text);
  return parser.Parse(out, error);
}

}  // namespace bio3dm
