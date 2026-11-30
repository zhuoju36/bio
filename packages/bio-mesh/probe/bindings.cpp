/*
 *  M4b 质量探针专用 Embind binding（P260）。
 *
 *  与 npm 包 autoremesher@0.1.1 的 binding 的**唯一区别**：保留上游
 *  `AutoRemesher::remeshedQuads()` 返回的**全部**多边形面（3–6 边，不丢三角/
 *  五边/六边），并输出与 `QuadMeshData` 相同的列式布局：
 *    positions:    Float32Array（每 3 个数一个顶点）
 *    faceOffsets:  Uint32Array（面数 + 1）
 *    faceVertices: Uint32Array（面顶点下标，顺序即绕序）
 *
 *  npm 包的 binding 会 `continue` 掉所有非四边形面，闭合输入因此出现边界边
 *  （见 docs/p252-quadremesh-decision.md §8），不能用来判断算法是否水密；本
 *  binding 专门修掉这一点。
 *
 *  Upstream: https://github.com/huxingyi/autoremesher
 *  Copyright (c) 2020-2026 Jeremy HU / Dust3D Project. MIT License.
 *  本文件同样以 MIT 分发（见仓库 LICENSE-MIT / NOTICE）。
 */
#include <cmath>
#include <cstdint>
#include <iostream>
#include <vector>
#include <emscripten/bind.h>
#include <emscripten/val.h>
#include <AutoRemesher/AutoRemesher>

using namespace emscripten;

namespace {

template <typename T>
std::vector<T> copyNumericArray(const val &source)
{
    if (source.isUndefined() || source.isNull())
        return {};

    if (!source["length"].isNumber())
        return {};

    const size_t length = source["length"].as<size_t>();
    std::vector<T> out;
    out.reserve(length);
    for (size_t i = 0; i < length; ++i)
        out.push_back(source[i].as<T>());
    return out;
}

void buildMesh(const std::vector<double> &vertexPositions,
    const std::vector<uint32_t> &triangleIndices,
    std::vector<AutoRemesher::Vector3> &vertices,
    std::vector<std::vector<size_t>> &triangles)
{
    vertices.reserve(vertexPositions.size() / 3);
    for (size_t i = 0; i + 2 < vertexPositions.size(); i += 3) {
        vertices.push_back(AutoRemesher::Vector3(vertexPositions[i],
            vertexPositions[i + 1],
            vertexPositions[i + 2]));
    }

    triangles.reserve(triangleIndices.size() / 3);
    for (size_t i = 0; i + 2 < triangleIndices.size(); i += 3) {
        triangles.push_back(std::vector<size_t> {
            (size_t)triangleIndices[i],
            (size_t)triangleIndices[i + 1],
            (size_t)triangleIndices[i + 2]
        });
    }
}

// Optional doubles use NaN as "unset" so 0 remains a valid explicit value
// (e.g. anisotropy=0 disables it; adaptivity=0 skips the adaptive field).
// modelType: 0 = Organic (default), 1 = HardSurface.
val remesh(const val &vertexPositions,
    const val &triangleIndices,
    double targetTriangleCount,
    double scaling,
    int modelType,
    double gradientAdaptivity,
    double sharpEdgeDegrees,
    double anisotropy,
    double smoothNormalDegrees)
{
    const std::vector<double> positions = copyNumericArray<double>(vertexPositions);
    const std::vector<uint32_t> indicesIn = copyNumericArray<uint32_t>(triangleIndices);

    std::vector<AutoRemesher::Vector3> vertices;
    std::vector<std::vector<size_t>> triangles;
    buildMesh(positions, indicesIn, vertices, triangles);

    AutoRemesher::AutoRemesher remesher(vertices, triangles);
    if (targetTriangleCount > 0)
        remesher.setTargetTriangleCount((size_t)targetTriangleCount);
    if (!std::isnan(scaling))
        remesher.setScaling(scaling);
    if (modelType == 1)
        remesher.setModelType(AutoRemesher::ModelType::HardSurface);
    if (!std::isnan(gradientAdaptivity))
        remesher.setGradientAdaptivity(gradientAdaptivity);
    if (!std::isnan(sharpEdgeDegrees))
        remesher.setSharpEdgeDegrees(sharpEdgeDegrees);
    if (!std::isnan(anisotropy))
        remesher.setAnisotropy(anisotropy);
    if (!std::isnan(smoothNormalDegrees))
        remesher.setSmoothNormalDegrees(smoothNormalDegrees);

    // 上游每次 remesh 都往 stderr 打阶段日志；探针只在需要时看 JS 侧计时，
    // 这里静音，失败仍由 remesh() 返回值表示。
    const std::ios_base::iostate saved = std::cerr.rdstate();
    std::cerr.setstate(std::ios_base::failbit);
    const bool ok = remesher.remesh();
    std::cerr.clear(saved);

    if (!ok)
        return val::null();

    const std::vector<AutoRemesher::Vector3> &outVerts = remesher.remeshedVertices();
    const std::vector<std::vector<size_t>> &outFaces = remesher.remeshedQuads();

    std::vector<float> flatVertices;
    flatVertices.reserve(outVerts.size() * 3);
    for (const auto &v : outVerts) {
        flatVertices.push_back((float)v.x());
        flatVertices.push_back((float)v.y());
        flatVertices.push_back((float)v.z());
    }

    // 保留全部面，不按大小丢弃。
    std::vector<uint32_t> faceOffsets;
    faceOffsets.reserve(outFaces.size() + 1);
    faceOffsets.push_back(0);
    std::vector<uint32_t> faceVertices;
    size_t totalCorners = 0;
    size_t nonQuadFaceCount = 0;
    for (const auto &face : outFaces) {
        totalCorners += face.size();
        if (face.size() != 4)
            ++nonQuadFaceCount;
    }
    faceVertices.reserve(totalCorners);
    for (const auto &face : outFaces) {
        for (const auto &index : face)
            faceVertices.push_back((uint32_t)index);
        faceOffsets.push_back((uint32_t)faceVertices.size());
    }

    val result = val::object();
    result.set("positions", val::global("Float32Array").new_(val::array(flatVertices)));
    result.set("faceOffsets", val::global("Uint32Array").new_(val::array(faceOffsets)));
    result.set("faceVertices", val::global("Uint32Array").new_(val::array(faceVertices)));
    result.set("faceCount", (double)outFaces.size());
    result.set("nonQuadFaceCount", (double)nonQuadFaceCount);
    result.set("backend", std::string("autoremesher-wasm@4a49f82"));
    return result;
}

} // namespace

EMSCRIPTEN_BINDINGS(autoremesher_probe)
{
    function("remesh", &remesh);
}
