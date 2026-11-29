# bio-occt-sidecar 最小运行镜像（K2）
#
# 构建上下文是仓库根：
#   docker build -f native/occt-sidecar/Dockerfile -t bio-occt-sidecar .
#
# 镜像内动态链接 OCCT（不把 OCCT 源码/二进制提交进仓库），LGPL 的可替换性由
# “用户可换 /opt/occt/lib 下的共享库”满足；构建步骤见 scripts/。
#
# 注意：构建阶段会从 GitHub codeload 下载 OCCT 源码（约 47 MB），需要网络。

# syntax=docker/dockerfile:1

FROM ubuntu:24.04 AS build

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential \
    cmake \
    curl \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY native/occt-sidecar ./native/occt-sidecar

# 只构建 Foundation / ModelingData / ModelingAlgorithms（含 Fillet/Mesh/BO）。
RUN ./native/occt-sidecar/scripts/build-occt-minimal.sh \
      --work /opt/occt-work \
      --prefix /opt/occt \
      --jobs "$(nproc)" \
  && ./native/occt-sidecar/scripts/build-sidecar.sh \
      --occt-dir /opt/occt \
      --prefix /opt/bio-occt \
      --jobs "$(nproc)"

FROM ubuntu:24.04 AS runtime

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends libstdc++6 \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 10001 --no-create-home sidecar

COPY --from=build /opt/occt /opt/occt
COPY --from=build /opt/bio-occt /opt/bio-occt

# 安装 RPATH 已包含构建时 /opt/occt/lib；这里再加一道，便于把镜像内的库
# 换到别的位置（LGPL 可替换性）。
ENV LD_LIBRARY_PATH=/opt/occt/lib

USER sidecar
ENTRYPOINT ["/opt/bio-occt/bin/bio-occt-sidecar"]
