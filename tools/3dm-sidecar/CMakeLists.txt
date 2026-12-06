# bio-3dm-native：原生 C++ 3dm sidecar（OpenNURBS）
#
# 为什么用 C++ + OpenNURBS 而不是继续用 Python `rhino3dm`：Python 版每读一个
# 对象都要建一个 Python 包装对象，1.73 GiB 文件实测 76.7 s / 3.5 GB；同一份
# 文件用 OpenNURBS 原生 C++ 直接遍历对象表，少了绑定层和 GC 压力。协议完全
# 不变（见 tools/rhino3dm-sidecar/import_3dm.py），Node 侧可以直接切换。
#
# OpenNURBS 获取（二选一，二选一即可）：
#   1) 构建脚本先 clone 到 build/third_party/opennurbs，再用
#      -DBIO_3DM_OPENNURBS_SOURCE_DIR=... 指向它（推荐，离线可复用）；
#   2) 不传该变量时用 FetchContent 从 GitHub 拉固定 tag（需要网络）。
#
# 第三方源码**不入库**：build/ 已被 .gitignore 忽略。
#
# 用法：
#   cmake -S tools/3dm-sidecar -B /tmp/bio-3dm-build -DCMAKE_BUILD_TYPE=Release
#   cmake --build /tmp/bio-3dm-build -j
#   产出：/tmp/bio-3dm-build/3dm-sidecar
#
# 或直接：tools/3dm-sidecar/build.sh

cmake_minimum_required(VERSION 3.16)
project(bio_3dm_sidecar LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

# 固定 tag：与 Python 版 rhino3dm 8.35 同一代 OpenNURBS，保证对同一份 3dm
# 的几何分类（IsArc/IsPolyline 的判定）尽可能一致。
set(BIO_3DM_OPENNURBS_TAG "v8.35.26251.13001" CACHE STRING
  "opennurbs git tag (keep in sync with requirements.txt / THIRD_PARTY_LICENSES.md)")

# 可由构建脚本预置（已 clone 好的源码目录），也可留空走 FetchContent。
set(BIO_3DM_OPENNURBS_SOURCE_DIR "" CACHE PATH
  "已有的 opennurbs 源码目录；留空则用 FetchContent 拉取")

if(BIO_3DM_OPENNURBS_SOURCE_DIR)
  if(NOT EXISTS "${BIO_3DM_OPENNURBS_SOURCE_DIR}/opennurbs.h")
    message(FATAL_ERROR
      "BIO_3DM_OPENNURBS_SOURCE_DIR=${BIO_3DM_OPENNURBS_SOURCE_DIR} 下没有 opennurbs.h；"
      "请指向 opennurbs 仓库根目录（build.sh 会 clone 到 build/third_party/opennurbs）。")
  endif()
  # EXCLUDE_FROM_ALL：只构建我们需要的 opennurbsStatic，不编它自带的共享库。
  add_subdirectory("${BIO_3DM_OPENNURBS_SOURCE_DIR}" "${CMAKE_BINARY_DIR}/opennurbs"
    EXCLUDE_FROM_ALL)
  set(BIO_3DM_OPENNURBS_INCLUDE "${BIO_3DM_OPENNURBS_SOURCE_DIR}")
else()
  include(FetchContent)
  message(STATUS "未指定 BIO_3DM_OPENNURBS_SOURCE_DIR，尝试从 GitHub 拉取 opennurbs ${BIO_3DM_OPENNURBS_TAG}")
  FetchContent_Declare(opennurbs
    GIT_REPOSITORY https://github.com/mcneel/opennurbs.git
    GIT_TAG "${BIO_3DM_OPENNURBS_TAG}"
    GIT_SHALLOW TRUE)
  FetchContent_MakeAvailable(opennurbs)
  set(BIO_3DM_OPENNURBS_INCLUDE "${opennurbs_SOURCE_DIR}")
endif()

add_executable(3dm-sidecar
  src/main.cpp
  src/import.cpp
  src/json_writer.cpp
  src/json_parser.cpp
  src/write_brep.cpp
  src/write_doc.cpp
)

target_include_directories(3dm-sidecar PRIVATE src)
# OpenNURBS 头文件用 SYSTEM 包含：它的 #pragma 宏在 GCC 下会刷一屏
# “unknown pragmas / 返回局部变量地址”的第三方告警，与本项目代码无关。
target_include_directories(3dm-sidecar SYSTEM PRIVATE "${BIO_3DM_OPENNURBS_INCLUDE}")

# opennurbsStatic 是静态库，它依赖的 zlib / freetype / android_uuid 也是静态库。
# GNU ld 按命令行顺序单遍解析，zlib 引用的 zcalloc 由 opennurbs 提供，会出现
# “先扫过 opennurbsStatic 再扫 zlib”的循环依赖；用 --start-group 让链接器
# 反复扫描这一组库。MSVC 不需要也无法接受这个参数（Windows 构建待补）。
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang" AND UNIX AND NOT APPLE)
  target_link_libraries(3dm-sidecar PRIVATE
    "-Wl,--start-group"
    opennurbsStatic
    zlib
    opennurbs_public_freetype
    android_uuid
    "-Wl,--end-group"
  )
else()
  target_link_libraries(3dm-sidecar PRIVATE opennurbsStatic)
endif()

if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(3dm-sidecar PRIVATE -Wall -Wextra)
endif()

install(TARGETS 3dm-sidecar RUNTIME DESTINATION bin)
