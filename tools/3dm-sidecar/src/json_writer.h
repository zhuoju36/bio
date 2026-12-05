/**
 * 极小的流式 JSON 写出器。
 *
 * 为什么自己写而不是引入 nlohmann/json：sidecar 只输出 NDJSON，每行结构固定
 * （header/object/done/error），不需要通用 DOM；而 mesh 一行可能有几十万个
 * 数字，DOM 会先建一棵树再序列化，等于把同一份数据在内存里存两遍。这里直接
 * 往 `std::string` 追加，写完一行立刻 `fflush`，内存上界是“当前这一行”。
 *
 * 数字口径：用 `std::to_chars` 的最短往返表示（与 Python `json.dumps` 的
 * repr 等价）。不追求与 Python 输出**逐字节**相同（例如整数 1.0 会写成 `1`），
 * 但每个值都能被 `JSON.parse` 还原成同一个 double——这是 Node 侧真正依赖的
 * 契约。非有限数（NaN/Inf）写成 `null` 而不是 Python 的 `NaN`：`NaN` 不是
 * 合法 JSON，会让 Node 的 `readNdjsonRecords` 整行报错甚至中断整份导入。
 *
 * 字符串按 UTF-8 原样输出（`ensure_ascii=False` 口径）：图层名/对象名可以是
 * 中文；控制字符按 `\u00XX` 转义，保证 JSON 合法。
 */

#pragma once

#include <cstddef>
#include <string>

namespace bio3dm {

/** 追加转义后的 UTF-8 内容（不含首尾引号）。 */
void AppendJsonEscaped(std::string& out, const std::string& utf8);

/** 追加 `"key":`；行内已有字段时自动补逗号（用在 `{` 之后也不会多写）。 */
void AppendKey(std::string& out, const char* key);

/** 追加带引号的字符串值。 */
void AppendString(std::string& out, const std::string& utf8);

/** 追加数字；NaN/Inf 输出 `null`（不是合法数值，不能让整行 JSON 失效）。 */
void AppendNumber(std::string& out, double value);

/** 追加整数。 */
void AppendInteger(std::string& out, long long value);

/** 追加布尔值。 */
void AppendBoolean(std::string& out, bool value);

/** 追加 `null`。 */
void AppendNull(std::string& out);

/** 追加 `"key":<value>` 的便捷包装。 */
void AppendNumberField(std::string& out, const char* key, double value);
void AppendIntegerField(std::string& out, const char* key, long long value);
void AppendBoolField(std::string& out, const char* key, bool value);
void AppendStringField(std::string& out, const char* key, const std::string& value);
void AppendNullField(std::string& out, const char* key);

/**
 * 追加数值数组。`get(i)` 返回第 i 项（double 或整型）。
 *
 * 模板而不是 std::function：mesh 一行几十万个数字，逐项虚调用是不必要的开销。
 */
template <typename Getter>
void AppendNumberArray(std::string& out, std::size_t count, Getter&& get) {
  out += '[';
  for (std::size_t i = 0; i < count; ++i) {
    if (i != 0) out += ',';
    AppendNumber(out, static_cast<double>(get(i)));
  }
  out += ']';
}

/** 同 {@link AppendNumberArray}，但项是整数（mesh indices）。 */
template <typename Getter>
void AppendIntegerArray(std::string& out, std::size_t count, Getter&& get) {
  out += '[';
  for (std::size_t i = 0; i < count; ++i) {
    if (i != 0) out += ',';
    AppendInteger(out, static_cast<long long>(get(i)));
  }
  out += ']';
}

}  // namespace bio3dm
