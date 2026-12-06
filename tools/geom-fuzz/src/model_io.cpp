#include "model_io.h"

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <string>

namespace gf {

std::string DeterministicUuid(int index) {
  char buffer[40];
  std::snprintf(buffer, sizeof(buffer), "b10f0000-0000-4000-8000-%012x",
                static_cast<unsigned int>(index));
  return std::string(buffer);
}

namespace {

bool WriteAtomically(const std::string& path, const ONX_Model& model,
                     std::string& error) {
  const std::string temporary = path + ".tmp";
  {
    std::FILE* probe = std::fopen(temporary.c_str(), "wb");
    if (probe == nullptr) {
      error = "无法创建临时文件 " + temporary + "：" + std::strerror(errno);
      return false;
    }
    std::fclose(probe);
    std::remove(temporary.c_str());
  }
  ON_wString log_text;
  ON_TextLog log(log_text);
  log.SetLevelOfDetail(ON_TextLog::LevelOfDetail::Minimum);
  if (!model.Write(temporary.c_str(), 0, &log)) {
    std::remove(temporary.c_str());
    const ON_String utf8 = log_text;
    const char* text = static_cast<const char*>(utf8);
    error = std::string("ONX_Model::Write 失败") +
            (text != nullptr && text[0] != '\0' ? std::string("：") + text : "");
    return false;
  }
  if (std::rename(temporary.c_str(), path.c_str()) != 0) {
    const int saved = errno;
    std::remove(temporary.c_str());
    error = "无法把临时文件重命名为 " + path + "：" + std::strerror(saved);
    return false;
  }
  return true;
}

}  // namespace

bool Write3dm(const std::string& path, std::vector<ModelObject>& objects,
              std::string& error) {
  ONX_Model model;
  model.m_settings.m_ModelUnitsAndTolerances.m_unit_system =
      ON::LengthUnitSystem::Meters;
  model.m_settings.m_ModelUnitsAndTolerances.SetAbsoluteTolerance(1e-9);
  model.m_settings.m_PageUnitsAndTolerances =
      model.m_settings.m_ModelUnitsAndTolerances;
  const int layer_index = model.AddDefaultLayer(L"geom-fuzz", ON_Color::Black);
  if (layer_index < 0) {
    error = "无法添加默认图层";
    return false;
  }

  for (ModelObject& object : objects) {
    if (object.object == nullptr) {
      error = "ModelObject 里存在空对象";
      return false;
    }
    ON_3dmObjectAttributes* attributes = new ON_3dmObjectAttributes();
    attributes->m_layer_index = layer_index;
    attributes->m_name = ON_wString(object.name.c_str());
    const ON_UUID uuid = ON_UuidFromString(object.uuid.c_str());
    if (!ON_UuidIsNil(uuid)) attributes->m_uuid = uuid;
    ON_Object* raw = object.object;
    object.object = nullptr;
    const ON_ModelComponentReference reference =
        model.AddManagedModelGeometryComponent(raw, attributes, true);
    if (reference.IsEmpty()) {
      delete raw;
      delete attributes;
      error = "把对象 " + object.uuid + " 加入 3dm 模型失败";
      return false;
    }
  }

  return WriteAtomically(path, model, error);
}

}  // namespace gf
