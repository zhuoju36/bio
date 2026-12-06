#include "metrics.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <vector>

namespace gf {
namespace {

// 标准 8 点 Gauss-Legendre 节点/权重（公开标准表，非任何内核源码）。
constexpr double kNodes[4] = {
    0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363};
constexpr double kWeights[4] = {
    0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763};

constexpr int kMaxDepth = 24;

inline double Gauss8(const std::function<double(double)>& f, double a, double b) {
  const double middle = 0.5 * (a + b);
  const double half = 0.5 * (b - a);
  double sum = 0.0;
  for (int index = 0; index < 4; ++index) {
    sum += kWeights[index] *
           (f(middle - half * kNodes[index]) + f(middle + half * kNodes[index]));
  }
  return sum * half;
}

double Adaptive1D(const std::function<double(double)>& f, double a, double b,
                  double tolerance, int depth, bool* depth_limited) {
  if (!(b > a)) return 0.0;
  const double whole = Gauss8(f, a, b);
  const double middle = 0.5 * (a + b);
  const double halves = Gauss8(f, a, middle) + Gauss8(f, middle, b);
  if (std::abs(halves - whole) <= tolerance || depth >= kMaxDepth) {
    if (depth >= kMaxDepth) *depth_limited = true;
    return halves;
  }
  return Adaptive1D(f, a, middle, tolerance * 0.5, depth + 1, depth_limited) +
         Adaptive1D(f, middle, b, tolerance * 0.5, depth + 1, depth_limited);
}

/// 二维张量积 8×8 Gauss。
inline double Gauss8x8(const std::function<double(double, double)>& f, double u0,
                       double u1, double v0, double v1) {
  const double um = 0.5 * (u0 + u1);
  const double uh = 0.5 * (u1 - u0);
  const double vm = 0.5 * (v0 + v1);
  const double vh = 0.5 * (v1 - v0);
  double sum = 0.0;
  for (int i = 0; i < 4; ++i) {
    const double ua = um - uh * kNodes[i];
    const double ub = um + uh * kNodes[i];
    for (int j = 0; j < 4; ++j) {
      const double va = vm - vh * kNodes[j];
      const double vb = vm + vh * kNodes[j];
      const double w = kWeights[i] * kWeights[j];
      sum += w * (f(ua, va) + f(ua, vb) + f(ub, va) + f(ub, vb));
    }
  }
  return sum * uh * vh;
}

double Adaptive2D(const std::function<double(double, double)>& f, double u0, double u1,
                  double v0, double v1, double tolerance, int depth,
                  bool* depth_limited) {
  if (!(u1 > u0) || !(v1 > v0)) return 0.0;
  const double whole = Gauss8x8(f, u0, u1, v0, v1);
  const double um = 0.5 * (u0 + u1);
  const double vm = 0.5 * (v0 + v1);
  const double halves = Gauss8x8(f, u0, um, v0, vm) +
                        Gauss8x8(f, u0, um, vm, v1) +
                        Gauss8x8(f, um, u1, v0, vm) +
                        Gauss8x8(f, um, u1, vm, v1);
  if (std::abs(halves - whole) <= tolerance || depth >= kMaxDepth) {
    if (depth >= kMaxDepth) *depth_limited = true;
    return halves;
  }
  const double quarter = tolerance * 0.25;
  const int next = depth + 1;
  return Adaptive2D(f, u0, um, v0, vm, quarter, next, depth_limited) +
         Adaptive2D(f, u0, um, vm, v1, quarter, next, depth_limited) +
         Adaptive2D(f, um, u1, v0, vm, quarter, next, depth_limited) +
         Adaptive2D(f, um, u1, vm, v1, quarter, next, depth_limited);
}

/// 取曲线的不光滑断点（SpanVector）；失败时退回参数域两端。
std::vector<double> CurveBreaks(const ON_Curve& curve) {
  std::vector<double> breaks;
  const ON_Interval domain = curve.Domain();
  const ON_SimpleArray<double> spans = curve.SpanVector();
  if (spans.Count() >= 2) {
    for (int index = 0; index < spans.Count(); ++index) breaks.push_back(spans[index]);
  }
  if (breaks.size() < 2) {
    breaks = {domain[0], domain[1]};
  }
  // 只保留有限、严格递增的断点，防止退化曲线把积分区间搞乱。
  std::vector<double> cleaned;
  for (double value : breaks) {
    if (!std::isfinite(value)) continue;
    if (cleaned.empty() || value > cleaned.back()) cleaned.push_back(value);
  }
  if (cleaned.size() < 2) cleaned = {domain[0], domain[1]};
  return cleaned;
}

/// 取曲面某个方向的不光滑断点并夹到 given_range。
std::vector<double> SurfaceBreaks(const ON_Surface& surface, int direction,
                                  const ON_Interval& range) {
  std::vector<double> breaks;
  const int count = surface.SpanCount(direction);
  if (count >= 1) {
    std::vector<double> spans(static_cast<size_t>(count) + 1);
    if (surface.GetSpanVector(direction, spans.data())) {
      breaks = spans;
    }
  }
  if (breaks.size() < 2) breaks = {range[0], range[1]};
  std::vector<double> clipped;
  clipped.push_back(range[0]);
  for (double value : breaks) {
    if (!std::isfinite(value)) continue;
    if (value > range[0] && value < range[1]) clipped.push_back(value);
  }
  clipped.push_back(range[1]);
  return clipped;
}

}  // namespace

Integral CurveLength(const ON_Curve& curve, double absolute_tolerance) {
  Integral result;
  const std::vector<double> breaks = CurveBreaks(curve);
  const double total_span = breaks.back() - breaks.front();
  if (!(total_span > 0.0)) return result;

  int hint = 0;
  bool evaluation_ok = true;
  const std::function<double(double)> speed = [&](double t) {
    ON_3dPoint point;
    ON_3dVector derivative;
    if (!curve.Ev1Der(t, point, derivative, 0, &hint)) {
      evaluation_ok = false;
      return 0.0;
    }
    return derivative.Length();
  };

  for (size_t index = 0; index + 1 < breaks.size(); ++index) {
    const double a = breaks[index];
    const double b = breaks[index + 1];
    const double share = absolute_tolerance * (b - a) / total_span;
    result.value +=
        Adaptive1D(speed, a, b, share, 0, &result.depth_limited);
  }
  if (!evaluation_ok) {
    result.value = std::nan("");
    result.depth_limited = false;
  }
  return result;
}

Integral SurfaceArea(const ON_Surface& surface, const ON_Interval& u_range,
                     const ON_Interval& v_range, double absolute_tolerance) {
  Integral result;
  const std::vector<double> u_breaks = SurfaceBreaks(surface, 0, u_range);
  const std::vector<double> v_breaks = SurfaceBreaks(surface, 1, v_range);
  const double area_weight =
      (u_range[1] - u_range[0]) * (v_range[1] - v_range[0]);
  if (!(area_weight > 0.0)) return result;

  int hint[2] = {0, 0};
  bool evaluation_ok = true;
  const std::function<double(double, double)> density = [&](double u, double v) {
    ON_3dPoint point;
    ON_3dVector du;
    ON_3dVector dv;
    if (!surface.Ev1Der(u, v, point, du, dv, 0, hint)) {
      evaluation_ok = false;
      return 0.0;
    }
    return ON_3dVector::CrossProduct(du, dv).Length();
  };

  for (size_t i = 0; i + 1 < u_breaks.size(); ++i) {
    for (size_t j = 0; j + 1 < v_breaks.size(); ++j) {
      const double u0 = u_breaks[i];
      const double u1 = u_breaks[i + 1];
      const double v0 = v_breaks[j];
      const double v1 = v_breaks[j + 1];
      const double share =
          absolute_tolerance * ((u1 - u0) * (v1 - v0)) / area_weight;
      result.value += Adaptive2D(density, u0, u1, v0, v1, share, 0,
                                 &result.depth_limited);
    }
  }
  if (!evaluation_ok) {
    result.value = std::nan("");
    result.depth_limited = false;
  }
  return result;
}

Integral ClosedPlanarCurveArea(const ON_Curve& curve, double absolute_tolerance) {
  Integral result;
  const std::vector<double> breaks = CurveBreaks(curve);
  const double total_span = breaks.back() - breaks.front();
  if (!(total_span > 0.0)) return result;

  int hint = 0;
  bool evaluation_ok = true;
  // 0.5 * (x*y' - y*x')
  const std::function<double(double)> integrand = [&](double t) {
    ON_3dPoint point;
    ON_3dVector derivative;
    if (!curve.Ev1Der(t, point, derivative, 0, &hint)) {
      evaluation_ok = false;
      return 0.0;
    }
    return 0.5 * (point.x * derivative.y - point.y * derivative.x);
  };

  for (size_t index = 0; index + 1 < breaks.size(); ++index) {
    const double a = breaks[index];
    const double b = breaks[index + 1];
    const double share = absolute_tolerance * (b - a) / total_span;
    result.value += Adaptive1D(integrand, a, b, share, 0, &result.depth_limited);
  }
  if (!evaluation_ok) {
    result.value = std::nan("");
    return result;
  }
  result.value = std::abs(result.value);
  return result;
}

Integral UntrimmedFaceAreaSum(const ON_Brep& brep, double absolute_tolerance) {
  Integral result;
  const int face_count = static_cast<int>(brep.m_F.Count());
  if (face_count == 0) return result;
  const double share = absolute_tolerance / static_cast<double>(face_count);
  for (int face_index = 0; face_index < face_count; ++face_index) {
    const ON_BrepFace& face = brep.m_F[face_index];
    const ON_Surface* surface = brep.m_S[face.m_si];
    if (surface == nullptr) continue;
    const ON_Interval u = surface->Domain(0);
    const ON_Interval v = surface->Domain(1);
    const Integral part = SurfaceArea(*surface, u, v, share);
    result.value += part.value;
    result.depth_limited = result.depth_limited || part.depth_limited;
  }
  return result;
}

Integral StarShapedBrepVolume(const ON_Brep& brep, double absolute_tolerance) {
  Integral result;
  const int face_count = static_cast<int>(brep.m_F.Count());
  if (face_count == 0) return result;

  // 参考点：所有面自然域采样点的平均（和 geom-rs 的散度定理思路相同，但这里
  // 只用于给"外法向"定号，不参与体积计算）。
  ON_3dPoint center(0.0, 0.0, 0.0);
  int sample_count = 0;
  for (int face_index = 0; face_index < face_count; ++face_index) {
    const ON_Surface* surface = brep.m_S[brep.m_F[face_index].m_si];
    if (surface == nullptr) continue;
    const ON_Interval u = surface->Domain(0);
    const ON_Interval v = surface->Domain(1);
    for (int i = 0; i < 3; ++i) {
      for (int j = 0; j < 3; ++j) {
        ON_3dPoint point;
        if (surface->EvPoint(u.ParameterAt((i + 0.5) / 3.0),
                             v.ParameterAt((j + 0.5) / 3.0), point)) {
          center += point;
          ++sample_count;
        }
      }
    }
  }
  if (sample_count == 0) return result;
  center = center / static_cast<double>(sample_count);

  const double share = absolute_tolerance / static_cast<double>(face_count);
  double total = 0.0;
  for (int face_index = 0; face_index < face_count; ++face_index) {
    const ON_BrepFace& face = brep.m_F[face_index];
    const ON_Surface* surface = brep.m_S[face.m_si];
    if (surface == nullptr) continue;
    const ON_Interval u = surface->Domain(0);
    const ON_Interval v = surface->Domain(1);
    int hint[2] = {0, 0};

    // 用参数中点判断该面参数化的法向朝内还是朝外。
    ON_3dPoint mid_point;
    ON_3dVector mid_du;
    ON_3dVector mid_dv;
    if (!surface->Ev1Der(u.ParameterAt(0.5), v.ParameterAt(0.5), mid_point, mid_du,
                         mid_dv, 0, hint)) {
      continue;
    }
    const ON_3dVector mid_normal = ON_3dVector::CrossProduct(mid_du, mid_dv);
    const ON_3dVector radial = mid_point - center;
    const double normal_dot_radial =
        mid_normal.x * radial.x + mid_normal.y * radial.y + mid_normal.z * radial.z;
    const double sign = normal_dot_radial >= 0.0 ? 1.0 : -1.0;

    const std::function<double(double, double)> density = [&](double uc, double vc) {
      ON_3dPoint point;
      ON_3dVector du;
      ON_3dVector dv;
      if (!surface->Ev1Der(uc, vc, point, du, dv, 0, hint)) return 0.0;
      const ON_3dVector normal = ON_3dVector::CrossProduct(du, dv);
      return sign * (point.x * normal.x + point.y * normal.y + point.z * normal.z) /
             3.0;
    };
    total += Adaptive2D(density, u[0], u[1], v[0], v[1], share, 0,
                        &result.depth_limited);
  }
  result.value = std::abs(total);
  return result;
}

}  // namespace gf
