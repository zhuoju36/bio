/*
 * bio-sdf: thin embind wrapper around libfive's C++ kernel.
 *
 * This file is part of the bio repository (MIT OR Apache-2.0) and is NOT part
 * of the libfive source tree. It is compiled together with libfive's core
 * sources (MPL-2.0); see ../../SOURCE_OFFER.md for the exact commit, patches
 * and build flags.
 *
 * Scope: build an f-rep from a small JSON document, evaluate it, and run
 * libfive's Dual Contouring mesher (single-threaded).
 */

#include <emscripten.h>
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <libfive/tree/tree.hpp>
#include <libfive/tree/operations.hpp>
#include <libfive/eval/eval_array.hpp>
#include <libfive/eval/evaluator.hpp>
#include <libfive/render/brep/mesh.hpp>
#include <libfive/render/brep/region.hpp>
#include <libfive/render/brep/settings.hpp>

#include <cmath>
#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <vector>

using namespace libfive;

/* ------------------------------------------------------------------ */
/* Minimal JSON reader (objects / arrays / strings / numbers / bools). */
/* ------------------------------------------------------------------ */

struct Json {
    enum Type { NUL, BOOL, NUM, STR, ARR, OBJ };
    Type type = NUL;
    bool boolean = false;
    double number = 0;
    std::string str;
    std::vector<Json> arr;
    std::map<std::string, Json> obj;

    const Json* find(const char* key) const {
        auto it = obj.find(key);
        return it == obj.end() ? nullptr : &it->second;
    }
};

class JsonParser {
public:
    explicit JsonParser(const std::string& text) : s(text) {}

    bool parse(Json& out) {
        skip();
        if (!value(out)) return false;
        skip();
        if (pos != s.size()) return fail("trailing characters");
        return true;
    }

    const std::string& error() const { return err; }

private:
    const std::string& s;
    size_t pos = 0;
    std::string err;

    bool fail(const char* msg) {
        if (err.empty()) {
            err = std::string(msg) + " at byte " + std::to_string(pos);
        }
        return false;
    }

    void skip() {
        while (pos < s.size()) {
            char c = s[pos];
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') ++pos;
            else break;
        }
    }

    bool lit(const char* word) {
        size_t n = std::strlen(word);
        if (s.compare(pos, n, word) != 0) return false;
        pos += n;
        return true;
    }

    bool value(Json& out) {
        if (pos >= s.size()) return fail("unexpected end of input");
        char c = s[pos];
        if (c == '{') return object(out);
        if (c == '[') return array(out);
        if (c == '"') {
            out.type = Json::STR;
            return string(out.str);
        }
        if (c == 't') { if (!lit("true")) return fail("bad literal"); out.type = Json::BOOL; out.boolean = true; return true; }
        if (c == 'f') { if (!lit("false")) return fail("bad literal"); out.type = Json::BOOL; out.boolean = false; return true; }
        if (c == 'n') { if (!lit("null")) return fail("bad literal"); out.type = Json::NUL; return true; }
        return number(out);
    }

    bool number(Json& out) {
        const char* begin = s.c_str() + pos;
        char* end = nullptr;
        double v = std::strtod(begin, &end);
        if (end == begin) return fail("expected number");
        pos += static_cast<size_t>(end - begin);
        out.type = Json::NUM;
        out.number = v;
        return true;
    }

    bool string(std::string& out) {
        if (s[pos] != '"') return fail("expected string");
        ++pos;
        out.clear();
        while (pos < s.size()) {
            char c = s[pos++];
            if (c == '"') return true;
            if (c != '\\') { out.push_back(c); continue; }
            if (pos >= s.size()) return fail("bad escape");
            char e = s[pos++];
            switch (e) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    if (pos + 4 > s.size()) return fail("bad unicode escape");
                    unsigned code = 0;
                    for (int i = 0; i < 4; ++i) {
                        char h = s[pos++];
                        code <<= 4;
                        if (h >= '0' && h <= '9') code |= (unsigned)(h - '0');
                        else if (h >= 'a' && h <= 'f') code |= (unsigned)(h - 'a' + 10);
                        else if (h >= 'A' && h <= 'F') code |= (unsigned)(h - 'A' + 10);
                        else return fail("bad unicode escape");
                    }
                    // ASCII-only consumers in this wrapper; UTF-8 encode basic code points.
                    if (code < 0x80) out.push_back((char)code);
                    else if (code < 0x800) {
                        out.push_back((char)(0xC0 | (code >> 6)));
                        out.push_back((char)(0x80 | (code & 0x3F)));
                    } else {
                        out.push_back((char)(0xE0 | (code >> 12)));
                        out.push_back((char)(0x80 | ((code >> 6) & 0x3F)));
                        out.push_back((char)(0x80 | (code & 0x3F)));
                    }
                    break;
                }
                default: return fail("unknown escape");
            }
        }
        return fail("unterminated string");
    }

    bool array(Json& out) {
        ++pos; // [
        out.type = Json::ARR;
        skip();
        if (pos < s.size() && s[pos] == ']') { ++pos; return true; }
        while (true) {
            Json item;
            skip();
            if (!value(item)) return false;
            out.arr.push_back(std::move(item));
            skip();
            if (pos >= s.size()) return fail("unterminated array");
            if (s[pos] == ']') { ++pos; return true; }
            if (s[pos] != ',') return fail("expected ',' in array");
            ++pos;
        }
    }

    bool object(Json& out) {
        ++pos; // {
        out.type = Json::OBJ;
        skip();
        if (pos < s.size() && s[pos] == '}') { ++pos; return true; }
        while (true) {
            skip();
            std::string key;
            if (!string(key)) return false;
            skip();
            if (pos >= s.size() || s[pos] != ':') return fail("expected ':'");
            ++pos;
            skip();
            Json item;
            if (!value(item)) return false;
            out.obj.emplace(std::move(key), std::move(item));
            skip();
            if (pos >= s.size()) return fail("unterminated object");
            if (s[pos] == '}') { ++pos; return true; }
            if (s[pos] != ',') return fail("expected ',' in object");
            ++pos;
        }
    }
};

/* ------------------------------------------------------------------ */
/* JSON tree -> libfive Tree                                            */
/* ------------------------------------------------------------------ */

struct BuildError {
    bool ok = true;
    std::string message;
};

static void setError(BuildError& e, const std::string& msg) {
    if (e.ok) e.message = msg;
    e.ok = false;
}

static const Json* field(const Json& n, const char* key) {
    return n.type == Json::OBJ ? n.find(key) : nullptr;
}

static double numberField(const Json& n, const char* key, double fallback,
                          BuildError& e, const char* where) {
    const Json* f = field(n, key);
    if (!f) return fallback;
    if (f->type != Json::NUM) {
        setError(e, std::string(where) + "." + key + " must be a number");
        return fallback;
    }
    return f->number;
}

static double requiredNumber(const Json& n, const char* key,
                             BuildError& e, const char* where) {
    const Json* f = field(n, key);
    if (!f || f->type != Json::NUM) {
        setError(e, std::string(where) + " requires numeric '" + key + "'");
        return 0.0;
    }
    return f->number;
}

static bool vec3Field(const Json& n, const char* key, double out[3],
                      BuildError& e, const char* where, bool required) {
    const Json* f = field(n, key);
    if (!f) {
        if (required) setError(e, std::string(where) + " requires '" + key + "'");
        return false;
    }
    if (f->type == Json::ARR && f->arr.size() == 3) {
        for (int i = 0; i < 3; ++i) {
            if (f->arr[i].type != Json::NUM) {
                setError(e, std::string(where) + "." + key + " must contain numbers");
                return false;
            }
            out[i] = f->arr[i].number;
        }
        return true;
    }
    if (f->type == Json::NUM) {
        out[0] = out[1] = out[2] = f->number;
        return true;
    }
    setError(e, std::string(where) + "." + key + " must be a number or [x,y,z]");
    return false;
}

static Tree tmin(const Tree& a, const Tree& b) { return libfive::min(a, b); }
static Tree tmax(const Tree& a, const Tree& b) { return libfive::max(a, b); }
static Tree tsquare(const Tree& a) { return a * a; }
static Tree tsqrt(const Tree& a) { return libfive::sqrt(a); }
static Tree tabs(const Tree& a) { return libfive::abs(a); }

/* Rotate (x,y,z) by the inverse Euler rotation Rz(rz)Ry(ry)Rx(rx). */
struct Coords { Tree x, y, z; };

static Coords rotateBy(const Coords& p, double rx, double ry, double rz) {
    // inverse of Rz*Ry*Rx: apply Rz(-rz), Ry(-ry), Rx(-rx)
    double cz = std::cos(-rz), sz = std::sin(-rz);
    Tree x1 = p.x * cz - p.y * sz;
    Tree y1 = p.x * sz + p.y * cz;
    Tree z1 = p.z;

    double cy = std::cos(-ry), sy = std::sin(-ry);
    Tree x2 = x1 * cy + z1 * sy;
    Tree y2 = y1;
    Tree z2 = -x1 * sy + z1 * cy;

    double cx = std::cos(-rx), sx = std::sin(-rx);
    Tree y3 = y2 * cx - z2 * sx;
    Tree z3 = y2 * sx + z2 * cx;
    return {x2, y3, z3};
}

static Tree buildNode(const Json& n, const Coords& p, BuildError& e);

static Tree buildNode(const Json& n, const Coords& p, BuildError& e) {
    if (!e.ok) return Tree::invalid();
    if (n.type != Json::OBJ) {
        setError(e, "node must be an object");
        return Tree::invalid();
    }
    const Json* opField = field(n, "op");
    if (!opField || opField->type != Json::STR) {
        setError(e, "node requires string 'op'");
        return Tree::invalid();
    }
    const std::string& op = opField->str;
    const Tree& x = p.x;
    const Tree& y = p.y;
    const Tree& z = p.z;

    if (op == "sphere") {
        double r = requiredNumber(n, "r", e, "sphere");
        return tsqrt(tsquare(x) + tsquare(y) + tsquare(z)) - r;
    }
    if (op == "box") {
        double s[3];
        if (!vec3Field(n, "size", s, e, "box", true)) return Tree::invalid();
        Tree qx = tabs(x) - s[0] * 0.5;
        Tree qy = tabs(y) - s[1] * 0.5;
        Tree qz = tabs(z) - s[2] * 0.5;
        Tree outside = tsqrt(tsquare(tmax(qx, 0.0)) + tsquare(tmax(qy, 0.0)) +
                             tsquare(tmax(qz, 0.0)));
        Tree inside = tmin(tmax(qx, tmax(qy, qz)), 0.0);
        return outside + inside;
    }
    if (op == "cylinder") {
        double r = requiredNumber(n, "r", e, "cylinder");
        double h = requiredNumber(n, "h", e, "cylinder");
        Tree rho = tsqrt(tsquare(x) + tsquare(y)) - r;
        Tree dz = tabs(z) - h * 0.5;
        Tree outside = tsqrt(tsquare(tmax(rho, 0.0)) + tsquare(tmax(dz, 0.0)));
        Tree inside = tmin(tmax(rho, dz), 0.0);
        return outside + inside;
    }
    if (op == "cone") {
        double r1 = requiredNumber(n, "r1", e, "cone");
        double r2 = requiredNumber(n, "r2", e, "cone");
        double h = requiredNumber(n, "h", e, "cone");
        if (h <= 0) { setError(e, "cone.h must be > 0"); return Tree::invalid(); }
        Tree rho = tsqrt(tsquare(x) + tsquare(y));
        Tree radius = r1 + (r2 - r1) * ((z + h * 0.5) / h);
        Tree side = rho - radius;
        // Normalize the side distance by the cone slope; caps stay as-is.
        double slope = (r2 - r1) / h;
        side = side / std::sqrt(1.0 + slope * slope);
        Tree cap = tabs(z) - h * 0.5;
        return tmax(side, cap);
    }
    if (op == "torus") {
        double R = requiredNumber(n, "R", e, "torus");
        double r = requiredNumber(n, "r", e, "torus");
        Tree q = tsqrt(tsquare(x) + tsquare(y)) - R;
        return tsqrt(tsquare(q) + tsquare(z)) - r;
    }
    if (op == "plane") {
        double nrm[3];
        if (!vec3Field(n, "normal", nrm, e, "plane", true)) return Tree::invalid();
        double len = std::sqrt(nrm[0]*nrm[0] + nrm[1]*nrm[1] + nrm[2]*nrm[2]);
        if (!(len > 0)) { setError(e, "plane.normal must be non-zero"); return Tree::invalid(); }
        double off = numberField(n, "offset", 0.0, e, "plane");
        return (x * (nrm[0]/len) + y * (nrm[1]/len) + z * (nrm[2]/len)) - off;
    }
    if (op == "union" || op == "intersect" || op == "smoothUnion" ||
        op == "subtract") {
        const Json* children = field(n, "children");
        if (!children || children->type != Json::ARR || children->arr.empty()) {
            setError(e, op + " requires non-empty 'children'");
            return Tree::invalid();
        }
        if (op == "subtract" && children->arr.size() != 2) {
            setError(e, "subtract requires exactly two children");
            return Tree::invalid();
        }
        Tree out = buildNode(children->arr[0], p, e);
        if (!e.ok) return Tree::invalid();
        if (op == "subtract") {
            Tree b = buildNode(children->arr[1], p, e);
            return tmax(out, -b);
        }
        for (size_t i = 1; i < children->arr.size() && e.ok; ++i) {
            Tree b = buildNode(children->arr[i], p, e);
            if (op == "union") out = tmin(out, b);
            else if (op == "intersect") out = tmax(out, b);
            else {
                double k = numberField(n, "k", 0.1, e, "smoothUnion");
                if (!(k > 0)) { setError(e, "smoothUnion.k must be > 0"); return Tree::invalid(); }
                Tree h = tmax(k - tabs(out - b), 0.0) / k;
                out = tmin(out, b) - h * h * (k * 0.25);
            }
        }
        return out;
    }
    if (op == "translate") {
        double t[3];
        if (!vec3Field(n, "by", t, e, "translate", true)) return Tree::invalid();
        const Json* child = field(n, "child");
        if (!child) { setError(e, "translate requires 'child'"); return Tree::invalid(); }
        return buildNode(*child, {x - t[0], y - t[1], z - t[2]}, e);
    }
    if (op == "rotate") {
        double r[3];
        if (!vec3Field(n, "euler", r, e, "rotate", true)) return Tree::invalid();
        const Json* child = field(n, "child");
        if (!child) { setError(e, "rotate requires 'child'"); return Tree::invalid(); }
        return buildNode(*child, rotateBy(p, r[0], r[1], r[2]), e);
    }
    if (op == "scale") {
        double s[3];
        if (!vec3Field(n, "by", s, e, "scale", true)) return Tree::invalid();
        for (int i = 0; i < 3; ++i) {
            if (!(s[i] > 0)) { setError(e, "scale.by must be > 0"); return Tree::invalid(); }
        }
        const Json* child = field(n, "child");
        if (!child) { setError(e, "scale requires 'child'"); return Tree::invalid(); }
        Tree out = buildNode(*child, {x / s[0], y / s[1], z / s[2]}, e);
        double k = std::fmin(s[0], std::fmin(s[1], s[2]));
        return out * k;
    }
    if (op == "offset") {
        double d = requiredNumber(n, "amount", e, "offset");
        const Json* child = field(n, "child");
        if (!child) { setError(e, "offset requires 'child'"); return Tree::invalid(); }
        return buildNode(*child, p, e) - d;
    }

    setError(e, "unknown op '" + op + "'");
    return Tree::invalid();
}

/* ------------------------------------------------------------------ */
/* Handles, evaluation, meshing                                        */
/* ------------------------------------------------------------------ */

struct Handle {
    explicit Handle(const Tree& t)
        : tree(t), eval(std::make_unique<ArrayEvaluator>(t)) {}
    Tree tree;
    std::unique_ptr<ArrayEvaluator> eval;
};

static std::map<int, std::unique_ptr<Handle>> g_handles;
static int g_next = 1;
static std::string g_lastError;

static Handle* lookup(int handle) {
    auto it = g_handles.find(handle);
    return it == g_handles.end() ? nullptr : it->second.get();
}

static int createTree(const std::string& json) {
    g_lastError.clear();
    Json doc;
    JsonParser parser(json);
    if (!parser.parse(doc)) {
        g_lastError = "JSON parse error: " + parser.error();
        return 0;
    }
    BuildError err;
    Coords p{Tree::X(), Tree::Y(), Tree::Z()};
    Tree tree = buildNode(doc, p, err);
    if (!err.ok || !tree.is_valid()) {
        g_lastError = err.ok ? "invalid tree" : err.message;
        return 0;
    }
    Tree optimized = tree.optimized();
    auto handle = std::make_unique<Handle>(optimized);
    int id = g_next++;
    g_handles.emplace(id, std::move(handle));
    return id;
}

static double evalTree(int handle, double x, double y, double z) {
    Handle* h = lookup(handle);
    if (!h) { g_lastError = "invalid handle"; return std::nan(""); }
    return h->eval->value(Eigen::Vector3f((float)x, (float)y, (float)z));
}

static emscripten::val meshTree(int handle, double minX, double minY, double minZ,
                               double maxX, double maxY, double maxZ,
                               double resolution) {
    g_lastError.clear();
    Handle* h = lookup(handle);
    if (!h) {
        g_lastError = "invalid handle";
        return emscripten::val::null();
    }
    if (!(maxX > minX) || !(maxY > minY) || !(maxZ > minZ)) {
        g_lastError = "mesh bounds must be non-empty (min < max on every axis)";
        return emscripten::val::null();
    }
    if (!(resolution > 0) || !std::isfinite(resolution)) {
        g_lastError = "resolution must be a finite number > 0";
        return emscripten::val::null();
    }

    const double longest = std::fmax(maxX - minX, std::fmax(maxY - minY, maxZ - minZ));
    const double minFeature = longest / resolution;

    Region<3> region({minX, minY, minZ}, {maxX, maxY, maxZ});
    BRepSettings settings;
    settings.workers = 1;
    settings.min_feature = minFeature;
    settings.alg = DUAL_CONTOURING;

    const double t0 = emscripten_get_now();
    std::unique_ptr<Mesh> mesh = Mesh::render(h->tree, region, settings);
    const double meshMs = emscripten_get_now() - t0;

    if (!mesh || mesh->verts.size() <= 1) {
        g_lastError = "libfive returned no mesh (the surface may lie on the region boundary or outside it; pad the bounds by at least one cell)";
        return emscripten::val::null();
    }

    const size_t vertCount = mesh->verts.size() - 1; // verts[0] is a marker
    const size_t triCount = mesh->branes.size();

    std::vector<float> positions(vertCount * 3);
    for (size_t i = 0; i < vertCount; ++i) {
        const auto& v = mesh->verts[i + 1];
        positions[i * 3 + 0] = v.x();
        positions[i * 3 + 1] = v.y();
        positions[i * 3 + 2] = v.z();
    }
    std::vector<uint32_t> indices(triCount * 3);
    for (size_t i = 0; i < triCount; ++i) {
        const auto& b = mesh->branes[i];
        indices[i * 3 + 0] = b.x() - 1;
        indices[i * 3 + 1] = b.y() - 1;
        indices[i * 3 + 2] = b.z() - 1;
    }

    using emscripten::val;
    val out = val::object();
    val jsPositions = val::global("Float32Array").new_(positions.size());
    jsPositions.call<void>("set", val(emscripten::typed_memory_view(
        positions.size(), positions.data())));
    val jsIndices = val::global("Uint32Array").new_(indices.size());
    jsIndices.call<void>("set", val(emscripten::typed_memory_view(
        indices.size(), indices.data())));

    out.set("positions", jsPositions);
    out.set("indices", jsIndices);
    out.set("vertexCount", (double)vertCount);
    out.set("triangleCount", (double)triCount);
    out.set("minFeature", minFeature);
    // libfive derives the octree level from the shortest bbox edge:
    // level = ceil(log2(min_edge / min_feature)), so cells per axis is a power of two.
    const double minEdge = std::fmin(maxX - minX, std::fmin(maxY - minY, maxZ - minZ));
    double level = std::ceil(std::log2(minEdge / minFeature));
    if (!(level > 0)) level = 0;
    out.set("cells", std::pow(2.0, level));
    out.set("meshMs", meshMs);
    val bounds = val::array();
    bounds.call<void>("push", minX, minY, minZ, maxX, maxY, maxZ);
    out.set("bounds", bounds);
    return out;
}

static void disposeTree(int handle) {
    g_handles.erase(handle);
}

static std::string lastError() {
    return g_lastError;
}

static double heapBytes() {
    return (double)__builtin_wasm_memory_size(0) * 65536.0;
}

static std::string version() {
    return "libfive@918387a (MPL-2.0), single-threaded wasm, dual contouring";
}

EMSCRIPTEN_BINDINGS(libfive_sdf) {
    emscripten::function("createTree", &createTree);
    emscripten::function("eval", &evalTree);
    emscripten::function("mesh", &meshTree);
    emscripten::function("dispose", &disposeTree);
    emscripten::function("lastError", &lastError);
    emscripten::function("heapBytes", &heapBytes);
    emscripten::function("version", &version);
}
