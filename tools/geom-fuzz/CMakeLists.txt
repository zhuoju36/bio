# geom-fuzz：用 OpenNURBS 生成固定种子的随机曲线/曲面/B-Rep 对拍数据集。
#
# 为什么单独建一个工具而不是改 `3dm-sidecar`：sidecar 的职责是"读 3dm → NDJSON"，
# 对拍需要的是"造 3dm + 独立计算参考指标"，两者的依赖、生命周期和构建产物都
# 不同；分开建 CMake 目标可以共用同一份 OpenNURBS 源码（不入库）而不互相污染。
#
# OpenNURBS 源码获取（与 3dm-sidecar 同口径）：
#   1) 优先复用 `../3dm-sidecar/build/third_party/opennurbs`（build.sh 会 clone
#      固定 tag 到这里）；
#   2) 也可以用 -DBIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR=... 指向任意 opennurbs 仓库；
#   3) 两者都不可用时用 FetchContent 从 GitHub 拉固定 tag（需要网络）。
#
# 用法：
#   cmake -S tools/geom-fuzz -B /tmp/geom-fuzz-build -DCMAKE_BUILD_TYPE=Release
#   cmake --build /tmp/geom-fuzz-build -j
#   产出：/tmp/geom-fuzz-build/geom-fuzz

cmake_minimum_required(VERSION 3.16)
project(bio_geom_fuzz LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

set(BIO_GEOM_FUZZ_OPENNURBS_TAG "v8.35.26251.13001" CACHE STRING
  "opennurbs git tag（与 3dm-sidecar 同步）")

set(BIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR "" CACHE PATH
  "已有的 opennurbs 源码目录；留空则回退到 3dm-sidecar 的构建目录或 FetchContent")

if(NOT BIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR)
  # 与 3dm-sidecar 共用一份 clone，避免重复下载 200+ MB。
  set(_sidecar_opennurbs
    "${CMAKE_CURRENT_SOURCE_DIR}/../3dm-sidecar/build/third_party/opennurbs")
  if(EXISTS "${_sidecar_opennurbs}/opennurbs.h")
    set(BIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR "${_sidecar_opennurbs}")
    message(STATUS "复用 3dm-sidecar 的 OpenNURBS 源码：${_sidecar_opennurbs}")
  endif()
endif()

if(BIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR)
  if(NOT EXISTS "${BIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR}/opennurbs.h")
    message(FATAL_ERROR
      "BIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR=${BIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR} "
      "下没有 opennurbs.h；请指向 opennurbs 仓库根目录。")
  endif()
  add_subdirectory("${BIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR}" "${CMAKE_BINARY_DIR}/opennurbs"
    EXCLUDE_FROM_ALL)
  set(BIO_GEOM_FUZZ_OPENNURBS_INCLUDE "${BIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR}")
else()
  include(FetchContent)
  message(STATUS "未找到本地 OpenNURBS，尝试从 GitHub 拉取 ${BIO_GEOM_FUZZ_OPENNURBS_TAG}")
  FetchContent_Declare(opennurbs
    GIT_REPOSITORY https://github.com/mcneel/opennurbs.git
    GIT_TAG "${BIO_GEOM_FUZZ_OPENNURBS_TAG}"
    GIT_SHALLOW TRUE)
  FetchContent_MakeAvailable(opennurbs)
  set(BIO_GEOM_FUZZ_OPENNURBS_INCLUDE "${opennurbs_SOURCE_DIR}")
endif()

add_executable(geom-fuzz
  src/main.cpp
  src/metrics.cpp
  src/model_io.cpp
  src/shapes.cpp
)

target_include_directories(geom-fuzz PRIVATE src)
# OpenNURBS 头文件用 SYSTEM：它的 #pragma 在 GCC 下会刷一屏与本项目无关的告警。
target_include_directories(geom-fuzz SYSTEM PRIVATE "${BIO_GEOM_FUZZ_OPENNURBS_INCLUDE}")

# 与 3dm-sidecar 相同的静态库链接顺序问题：zlib 引用的 zcalloc 由 opennurbs 提供，
# GNU ld 单遍扫描会成环，用 --start-group 让链接器反复扫描这一组。
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang" AND UNIX AND NOT APPLE)
  target_link_libraries(geom-fuzz PRIVATE
    "-Wl,--start-group"
    opennurbsStatic
    zlib
    opennurbs_public_freetype
    android_uuid
    "-Wl,--end-group"
  )
else()
  target_link_libraries(geom-fuzz PRIVATE opennurbsStatic)
endif()

if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(geom-fuzz PRIVATE -Wall -Wextra)
endif()

install(TARGETS geom-fuzz RUNTIME DESTINATION bin)
