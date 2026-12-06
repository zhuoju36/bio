// geom-fuzz：OpenNURBS 随机几何对拍数据生成器。
//
// 一次调用产出（默认写到 --out 目录）：
//   curves.3dm           全部随机曲线（OpenNURBS 对象）
//   surfaces.3dm         未裁剪曲面 + 裁剪单面 B-Rep
//   breps.3dm            随机 B-Rep（box/棱柱/旋转壳/NURBS 棱柱/四边形球）
//   expected-metrics.json 每条记录的 id/类型/几何/参考长度面积体积/valid
//
// 指标参考值的口径见 src/metrics.h 顶部注释（开源 OpenNURBS 不含 Length/
// Area/Volume，参考值由本工具独立积分 + 解析公式给出）。
//
// 用法：
//   geom-fuzz --out /path/to/out [--seed 20261206]
//             [--curves 240] [--surfaces 132] [--trimmed-surfaces 24]
//             [--breps 68]

#include <cinttypes>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <string>

#include "opennurbs.h"

#include "json_writer.h"
#include "model_io.h"
#include "rng.h"
#include "shapes.h"

namespace {

struct CliOptions {
  std::string out = "out";
  uint64_t seed = 20261206;
  gf::GenerateOptions generate;
};

void PrintUsage(std::FILE* stream) {
  std::fprintf(stream,
               "用法：geom-fuzz --out DIR [--seed N] [--curves N] "
               "[--surfaces N] [--trimmed-surfaces N] [--breps N]\n");
}

bool ParseUnsigned(const char* text, uint64_t* value) {
  if (text == nullptr || text[0] == '\0') return false;
  char* end = nullptr;
  const unsigned long long parsed = std::strtoull(text, &end, 10);
  if (end == nullptr || *end != '\0') return false;
  *value = parsed;
  return true;
}

bool ParseCli(int argc, char** argv, CliOptions& options) {
  for (int index = 1; index < argc; ++index) {
    const std::string argument = argv[index] == nullptr ? "" : argv[index];
    auto next = [&](const char* name) -> const char* {
      if (index + 1 >= argc) {
        std::fprintf(stderr, "%s 缺少参数值\n", name);
        return nullptr;
      }
      return argv[++index];
    };
    if (argument == "--out") {
      const char* value = next("--out");
      if (value == nullptr) return false;
      options.out = value;
    } else if (argument == "--seed") {
      const char* value = next("--seed");
      uint64_t parsed = 0;
      if (value == nullptr || !ParseUnsigned(value, &parsed)) {
        std::fprintf(stderr, "--seed 需要非负整数\n");
        return false;
      }
      options.seed = parsed;
    } else if (argument == "--curves") {
      const char* value = next("--curves");
      uint64_t parsed = 0;
      if (value == nullptr || !ParseUnsigned(value, &parsed)) return false;
      options.generate.curves = static_cast<int>(parsed);
    } else if (argument == "--surfaces") {
      const char* value = next("--surfaces");
      uint64_t parsed = 0;
      if (value == nullptr || !ParseUnsigned(value, &parsed)) return false;
      options.generate.surfaces = static_cast<int>(parsed);
    } else if (argument == "--trimmed-surfaces") {
      const char* value = next("--trimmed-surfaces");
      uint64_t parsed = 0;
      if (value == nullptr || !ParseUnsigned(value, &parsed)) return false;
      options.generate.trimmed_surfaces = static_cast<int>(parsed);
    } else if (argument == "--breps") {
      const char* value = next("--breps");
      uint64_t parsed = 0;
      if (value == nullptr || !ParseUnsigned(value, &parsed)) return false;
      options.generate.breps = static_cast<int>(parsed);
    } else if (argument == "-h" || argument == "--help") {
      PrintUsage(stdout);
      return false;
    } else {
      std::fprintf(stderr, "未知参数：%s\n", argument.c_str());
      PrintUsage(stderr);
      return false;
    }
  }
  return true;
}

bool WriteExpectedMetrics(const std::string& path, const CliOptions& options,
                          const gf::Dataset& dataset, std::string& error) {
  gf::JsonWriter writer;
  writer.BeginObject();
  writer.Key("format");
  writer.String("geom-fuzz/openurbs-metrics");
  writer.Key("version");
  writer.Number(1);
  writer.Key("generator");
  writer.String("bio/tools/geom-fuzz");
  writer.Key("seed");
  writer.Number(static_cast<double>(options.seed));
  writer.Key("units");
  writer.String("m");
  writer.Key("referenceTolerance");
  writer.Number(1e-9);
  writer.Key("openurbsTag");
  writer.String("v8.35.26251.13001");
  writer.Key("referenceNote");
  writer.String(
      "开源 OpenNURBS 公共 API 不含 ON_Curve::Length / ON_Surface::Area / "
      "ON_Brep::Area/Volume / ON_MassProperties；length/area/volume 由 geom-fuzz "
      "用 OpenNURBS 求值 + 自适应 Gauss 积分或解析公式独立计算。"
      "curve/surface 条目内嵌 geom-core 口径的精确几何，brep/裁剪曲面走 "
      "3dm-sidecar --breps-topology 的 NDJSON。");
  writer.Key("counts");
  writer.BeginObject();
  writer.Key("curves");
  writer.Number(dataset.curve_count);
  writer.Key("surfaces");
  writer.Number(dataset.surface_count);
  writer.Key("trimmedSurfaces");
  writer.Number(dataset.trimmed_surface_count);
  writer.Key("breps");
  writer.Number(dataset.brep_count);
  writer.EndObject();
  writer.Key("generationFailures");
  writer.Number(dataset.generation_failures);
  writer.Key("selfCheck");
  writer.BeginObject();
  writer.Key("curveAnalyticChecked");
  writer.Number(dataset.curve_analytic_checked);
  writer.Key("curveAnalyticMaxRelError");
  writer.Number(dataset.curve_analytic_max_rel);
  writer.Key("surfaceAnalyticChecked");
  writer.Number(dataset.surface_analytic_checked);
  writer.Key("surfaceAnalyticMaxRelError");
  writer.Number(dataset.surface_analytic_max_rel);
  writer.EndObject();
  if (!dataset.warnings.empty()) {
    writer.Key("warnings");
    writer.BeginArray();
    for (const std::string& warning : dataset.warnings) {
      writer.String(warning);
    }
    writer.EndArray();
  }
  writer.Key("curves");
  writer.Raw("[" + dataset.curves_json + "]");
  writer.Key("surfaces");
  writer.Raw("[" + dataset.surfaces_json + "]");
  writer.Key("breps");
  writer.Raw("[" + dataset.breps_json + "]");
  writer.EndObject();

  std::FILE* file = std::fopen(path.c_str(), "wb");
  if (file == nullptr) {
    error = "无法创建 " + path;
    return false;
  }
  const std::string text = writer.Take();
  const size_t written = std::fwrite(text.data(), 1, text.size(), file);
  std::fclose(file);
  if (written != text.size()) {
    error = "写 " + path + " 时字节数不完整";
    return false;
  }
  return true;
}

}  // namespace

int main(int argc, char** argv) {
  CliOptions options;
  if (!ParseCli(argc, argv, options)) {
    // --help 与参数错误都返回 2，方便脚本区分"没跑"和"跑失败"。
    return 2;
  }
  if (options.generate.trimmed_surfaces < 0 ||
      options.generate.surfaces < options.generate.trimmed_surfaces) {
    std::fprintf(stderr, "曲面总数必须 >= 裁剪曲面数 >= 0\n");
    return 2;
  }

  std::error_code directory_error;
  std::filesystem::create_directories(options.out, directory_error);
  if (directory_error) {
    std::fprintf(stderr, "无法创建输出目录 %s：%s\n", options.out.c_str(),
                 directory_error.message().c_str());
    return 1;
  }

  ON::Begin();
  ON_EnableDebugErrorMessage(0);

  gf::Rng rng(options.seed);
  gf::Dataset dataset;
  std::string error;
  if (!gf::GenerateDataset(rng, options.generate, dataset, error)) {
    std::fprintf(stderr, "生成失败：%s\n", error.c_str());
    ON::End();
    return 1;
  }

  struct Target {
    const char* file;
    std::vector<gf::ModelObject>* objects;
  };
  const Target targets[3] = {
      {"curves.3dm", &dataset.curve_objects},
      {"surfaces.3dm", &dataset.surface_objects},
      {"breps.3dm", &dataset.brep_objects},
  };
  for (const Target& target : targets) {
    const std::string path =
        (std::filesystem::path(options.out) / target.file).string();
    if (!gf::Write3dm(path, *target.objects, error)) {
      std::fprintf(stderr, "写 3dm 失败（%s）：%s\n", path.c_str(), error.c_str());
      ON::End();
      return 1;
    }
  }

  const std::string metrics_path =
      (std::filesystem::path(options.out) / "expected-metrics.json").string();
  if (!WriteExpectedMetrics(metrics_path, options, dataset, error)) {
    std::fprintf(stderr, "写期望 JSON 失败：%s\n", error.c_str());
    ON::End();
    return 1;
  }

  std::printf("geom-fuzz seed=%" PRIu64 " out=%s\n", options.seed,
              options.out.c_str());
  std::printf("  曲线 %d 条，曲面 %d 张（裁剪 %d），B-Rep %d 个\n",
              dataset.curve_count, dataset.surface_count,
              dataset.trimmed_surface_count, dataset.brep_count);
  std::printf(
      "  自检：曲线解析值 %d 条，最大相对差 %.3e；曲面解析值 %d 张，最大相对差 "
      "%.3e\n",
      dataset.curve_analytic_checked, dataset.curve_analytic_max_rel,
      dataset.surface_analytic_checked, dataset.surface_analytic_max_rel);
  if (dataset.generation_failures != 0) {
    std::printf("  生成失败 %d 个（见 expected-metrics.json warnings）\n",
                dataset.generation_failures);
  }
  std::printf("  期望指标：%s\n", metrics_path.c_str());

  ON::End();
  return 0;
}
