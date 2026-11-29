/**
 * transform.mjs —— 刚体变换与 3×4 矩阵
 *
 * 矩阵约定：行优先 3×4
 *   [ r00 r01 r02 tx ]
 *   [ r10 r11 r12 ty ]
 *   [ r20 r21 r22 tz ]
 *   以扁平数组表示：[r00,r01,r02,tx, r10,r11,r12,ty, r20,r21,r22,tz]
 *   点变换为 p' = R·p + t（列向量约定）
 */

export class Transform {
  constructor(kernel) {
    this.k = kernel;
  }

  /** 单位矩阵 */
  identity() {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  }

  /** 应用到点 */
  apply(m, x, y, z) {
    return [
      m[0] * x + m[1] * y + m[2] * z + m[3],
      m[4] * x + m[5] * y + m[6] * z + m[7],
      m[8] * x + m[9] * y + m[10] * z + m[11],
    ];
  }

  /** 矩阵相乘（a 之后应用 b，即 a∘b） */
  multiply(a, b) {
    const r = new Array(12);
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j];
      }
      r[i * 4 + 3] = a[i * 4] * b[3] + a[i * 4 + 1] * b[7] + a[i * 4 + 2] * b[11] + a[i * 4 + 3];
    }
    return r;
  }

  /** 求逆（刚体变换的逆 = Rᵀ, −Rᵀt） */
  invert(m) {
    const r00 = m[0], r01 = m[1], r02 = m[2];
    const r10 = m[4], r11 = m[5], r12 = m[6];
    const r20 = m[8], r21 = m[9], r22 = m[10];
    const tx = m[3], ty = m[7], tz = m[11];
    // Rᵀ
    const R = [r00, r10, r20, r01, r11, r21, r02, r12, r22];
    const t = [
      -(R[0] * tx + R[1] * ty + R[2] * tz),
      -(R[3] * tx + R[4] * ty + R[5] * tz),
      -(R[6] * tx + R[7] * ty + R[8] * tz),
    ];
    return [R[0], R[1], R[2], t[0], R[3], R[4], R[5], t[1], R[6], R[7], R[8], t[2]];
  }

  /** 行列式 */
  determinant(m) {
    const a = m[0], b = m[1], c = m[2];
    const d = m[4], e = m[5], f = m[6];
    const g = m[8], h = m[9], i = m[10];
    return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  }

  /** 是否为纯旋转（det=+1，无镜像） */
  isProperRotation(m) {
    return Math.abs(this.determinant(m) - 1) < 1e-6;
  }

  /** 由旋转矩阵（3×3 行优先）与平移构造 3×4 */
  fromRotationTranslation(R, t) {
    return [R[0], R[1], R[2], t[0], R[3], R[4], R[5], t[1], R[6], R[7], R[8], t[2]];
  }

  /** 平移矩阵 */
  translation(dx, dy, dz) {
    return [1, 0, 0, dx, 0, 1, 0, dy, 0, 0, 1, dz];
  }

  /** 绕任意轴旋转（角度制），支点默认原点 */
  rotation(axis, degrees, pivot) {
    const [px, py, pz] = pivot || [0, 0, 0];
    const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
    const x = axis[0] / len, y = axis[1] / len, z = axis[2] / len;
    const a = (degrees * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a), C = 1 - c;
    const R = [
      c + x * x * C, x * y * C - z * s, x * z * C + y * s,
      y * x * C + z * s, c + y * y * C, y * z * C - x * s,
      z * x * C - y * s, z * y * C + x * s, c + z * z * C,
    ];
    // 绕支点旋转：p' = R(p − pivot) + pivot
    const t = [
      px - (R[0] * px + R[1] * py + R[2] * pz),
      py - (R[3] * px + R[4] * py + R[5] * pz),
      pz - (R[6] * px + R[7] * py + R[8] * pz),
    ];
    return this.fromRotationTranslation(R, t);
  }

  /** 镜像矩阵（相对某坐标平面） */
  mirror(plane) {
    // plane: 'x' | 'y' | 'z' | 法向量数组
    let n;
    if (plane === 'x') n = [1, 0, 0];
    else if (plane === 'y') n = [0, 1, 0];
    else if (plane === 'z') n = [0, 0, 1];
    else n = plane;
    const [a, b, c] = n;
    const R = [
      1 - 2 * a * a, -2 * a * b, -2 * a * c,
      -2 * b * a, 1 - 2 * b * b, -2 * b * c,
      -2 * c * a, -2 * c * b, 1 - 2 * c * c,
    ];
    return this.fromRotationTranslation(R, [0, 0, 0]);
  }

  /** 把 3×4 矩阵转成 OCCT gp_Trsf */
  toTrsf(m) {
    const oc = this.k.oc;
    const trsf = new oc.gp_Trsf_1();
    trsf.SetValues(
      m[0], m[1], m[2], m[3],
      m[4], m[5], m[6], m[7],
      m[8], m[9], m[10], m[11]
    );
    return trsf;
  }

  /** 对 B-rep 形状应用变换，返回新形状 */
  applyToShape(shape, m) {
    const oc = this.k.oc;
    const trsf = this.toTrsf(m);
    const maker = new oc.BRepBuilderAPI_Transform_2(shape, trsf, true);
    return maker.Shape();
  }

  /** 对点云应用变换 */
  applyToCloud(xyz, m) {
    const out = new Float64Array(xyz.length);
    for (let i = 0; i < xyz.length; i += 3) {
      const x = xyz[i], y = xyz[i + 1], z = xyz[i + 2];
      out[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
      out[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
      out[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    }
    return out;
  }
}

export default Transform;
