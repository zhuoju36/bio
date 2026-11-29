# bio-occt-sidecar：原生 OCCT 最小几何 sidecar（K2）
#
# 依赖一个已构建的 OCCT（Core/ModelingData/ModelingAlgorithms + Fillet）。
# 构建方式见 scripts/build-occt-minimal.sh；不提交 OCCT 源码或二进制。
#
# 用法：
#   cmake -S native/occt-sidecar -B /tmp/build-sidecar \
#     -DCMAKE_BUILD_TYPE=Release \
#     -DOpenCASCADE_DIR=/tmp/occt/install/lib/cmake/opencascade
#   cmake --build /tmp/build-sidecar -j

cmake_minimum_required(VERSION 3.16)
project(bio_occt_sidecar LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

# 可替换的 OCCT：不把路径写死，部署方可用 -DOpenCASCADE_DIR=… 指向自己的构建。
find_package(OpenCASCADE REQUIRED)

add_executable(bio-occt-sidecar
  src/main.cpp
  src/sidecar.cpp
  src/geometry.cpp
)

target_include_directories(bio-occt-sidecar PRIVATE
  src
  third_party
  ${OpenCASCADE_INCLUDE_DIR}
)

target_link_libraries(bio-occt-sidecar PRIVATE ${OpenCASCADE_LIBRARIES})

if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(bio-occt-sidecar PRIVATE -Wall -Wextra)
endif()

# 让安装后的可执行文件在 $prefix/bin 下通过相对 rpath 找到 $prefix/lib 的
# OCCT 共享库：部署方替换库（LGPL 要求可替换）时不需要改启动脚本。
# 用 DT_RPATH（--disable-new-dtags）而不是 DT_RUNPATH：RUNPATH 只作用于直接
# 依赖，OCCT 各 TK 库之间还有相互依赖，部署时必须让 rpath 传递下去。代价是
# 该二进制优先用构建时路径找库；发布构建请用 build-sidecar.sh 的安装副本，
# 或把 OCCT 库放到系统搜索路径。
set_target_properties(bio-occt-sidecar PROPERTIES
  BUILD_RPATH "${OpenCASCADE_LIBRARY_DIR}"
  # 两个位置：部署方把 OCCT 库放在 sidecar 的 ../lib（自包含发布），或沿用
  # 构建时的 OCCT 安装前缀（/tmp 本地验证、Docker 内 /opt/occt）。
  INSTALL_RPATH "$ORIGIN/../lib:${OpenCASCADE_LIBRARY_DIR}"
  BUILD_WITH_INSTALL_RPATH FALSE
  LINK_FLAGS "-Wl,--disable-new-dtags"
)

install(TARGETS bio-occt-sidecar RUNTIME DESTINATION bin)
