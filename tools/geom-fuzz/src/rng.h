// 确定性随机数发生器。
//
// 对拍数据必须可复现：同一个 --seed 必须逐字节生成同一份 3dm 与 expected JSON。
// 用 std::mt19937_64（标准库、跨平台稳定）而不是 random_device；所有尺寸都从
// 这个流里取，生成顺序固定。

#pragma once

#include <cstdint>
#include <random>

namespace gf {

class Rng {
 public:
  explicit Rng(uint64_t seed) : engine_(seed) {}

  uint64_t Next() { return engine_(); }

  /// [0, 1) 均匀分布。
  double Uniform() {
    // 取高 53 位，避免 double 尾数丢失低位的偏差。
    return static_cast<double>(engine_() >> 11) * (1.0 / 9007199254740992.0);
  }

  /// [low, high) 均匀分布。
  double Range(double low, double high) { return low + (high - low) * Uniform(); }

  /// [low, high] 闭区间整数。
  int Int(int low, int high) {
    const int span = high - low + 1;
    return low + static_cast<int>(Next() % static_cast<uint64_t>(span));
  }

  bool Coin(double probability = 0.5) { return Uniform() < probability; }

 private:
  std::mt19937_64 engine_;
};

}  // namespace gf
