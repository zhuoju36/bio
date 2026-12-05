/**
 * 极小的 JSON DOM 解析器（只服务 sidecar 的写回模式）。
 *
 * 为什么自己写：sidecar 的读路径只需要**写** JSON（json_writer），写回模式需要
 * **读** sidecar 自己产出的 Brep JSON 与 geom-core 的 `bio-geom` 文档。引入
 * nlohmann/json 会把一个 2 万行的第三方头文件塞进仓库；而这里只需要一个够用
 * 的递归下降解析器：对象/数组/字符串/数字/布尔/null，带路径化错误。
 *
 * 约束（与 JSON 规范一致，且对输入更严格一点）：
 *  - 数字只接受标准 JSON 语法，不接受 NaN/Infinity、前导 +、前导 0、裸小数点；
 *  - 字符串支持 `\uXXXX` 转义与代理对，输出 UTF-8；
 *  - 对象重复键报错（避免“同名字段哪个生效”的歧义）；
 *  - 深度上限 256，防止恶意输入把栈打穿；
 *  - 解析完一个值后只允许空白字符，否则报 trailing garbage。
 *
 * 错误信息带字节偏移（NDJSON 场景由调用方补上行号），便于定位坏输入。
 */

#pragma once

#include <string>
#include <utility>
#include <vector>

namespace bio3dm {

/** 一个 JSON 值。 */
class JsonValue {
 public:
  enum class Type { Null, Bool, Number, String, Array, Object };

  Type type = Type::Null;
  bool boolean = false;
  double number = 0.0;
  std::string text;
  std::vector<JsonValue> items;
  std::vector<std::pair<std::string, JsonValue>> members;

  bool IsNull() const { return type == Type::Null; }
  bool IsBool() const { return type == Type::Bool; }
  bool IsNumber() const { return type == Type::Number; }
  bool IsString() const { return type == Type::String; }
  bool IsArray() const { return type == Type::Array; }
  bool IsObject() const { return type == Type::Object; }

  /** 取对象成员；不存在或不是对象时返回 nullptr。同名字段已在解析期拒绝。 */
  const JsonValue* Find(const std::string& key) const;
};

/**
 * 解析一段完整 JSON 文本（允许前后空白）。
 *
 * @param text  输入文本
 * @param out   成功时写入解析结果
 * @param error 失败时写入可读原因（含字节偏移）
 * @return      成功返回 true
 */
bool ParseJson(const std::string& text, JsonValue& out, std::string& error);

}  // namespace bio3dm
