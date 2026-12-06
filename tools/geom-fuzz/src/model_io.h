// 写 .3dm（OpenNURBS ONX_Model）与确定性对象 id。
//
// 对拍要求 expected-metrics.json 里的 id 能对上 3dm 读出来的 NDJSON `id`，
// 所以这里**自己分配确定性 GUID**（不依赖 OpenNURBS 的随机 UUID），
// 3dm 侧只是一个字节容器；sidecar 读回对象的 m_uuid 就是同一个 id。

#pragma once

#include <string>
#include <vector>

#include "opennurbs.h"

namespace gf {

/// 一个待写出的对象；`object` 所有权在 Write3dm 内部转给 ONX_Model。
struct ModelObject {
  ON_Object* object = nullptr;
  std::string name;
  std::string uuid;
};

/// 确定性 GUID：b10f0000-0000-4000-8000-<index 的 12 位十六进制>。
std::string DeterministicUuid(int index);

/// 写一个单位 m、绝对容差 1e-9 的 3dm。
///
/// 失败返回 false 并填 error；成功时 objects 里的指针所有权已转移。
bool Write3dm(const std::string& path, std::vector<ModelObject>& objects,
              std::string& error);

}  // namespace gf
