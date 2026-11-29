/**
 * math3.mjs —— 3D 线性代数（PCA / SVD / Kabsch / 轴对齐变换集合）
 *
 * 这里的 Kabsch 实现非常关键：
 *   错误做法：直接对非对称的协方差矩阵 H 做 Jacobi 特征分解 → 得到垃圾旋转
 *   正确做法：对 HᵀH（对称）做 Jacobi 特征分解得 V 与奇异值，再令 U = H·V·S⁻¹，R = V·Uᵀ
 * 单元测试：相同点云配准残差 0；平移 2e-15；30° 旋转 5e-15
 */

/** 对称 3×3 矩阵 Jacobi 特征分解 */
export function jacobiSym3(A) {
  // A: [a00,a01,a02, a01,a11,a12, a02,a12,a22]
  const a = [[A[0], A[1], A[2]], [A[3], A[4], A[5]], [A[6], A[7], A[8]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

  for (let sweep = 0; sweep < 60; sweep++) {
    const off = a[0][1] * a[0][1] + a[0][2] * a[0][2] + a[1][2] * a[1][2];
    if (off < 1e-30) break;
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-30) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const tSign = theta >= 0 ? 1 : -1;
        const t = tSign / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) { const kp = a[k][p], kq = a[k][q]; a[k][p] = c * kp - s * kq; a[k][q] = s * kp + c * kq; }
        for (let k = 0; k < 3; k++) { const pk = a[p][k], qk = a[q][k]; a[p][k] = c * pk - s * qk; a[q][k] = s * pk + c * qk; }
        for (let k = 0; k < 3; k++) { const kp = v[k][p], kq = v[k][q]; v[k][p] = c * kp - s * kq; v[k][q] = s * kp + c * kq; }
      }
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: v };
}

export function centroidOfCloud(xyz) {
  const n = xyz.length / 3;
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < xyz.length; i += 3) { x += xyz[i]; y += xyz[i + 1]; z += xyz[i + 2]; }
  return [x / n, y / n, z / n];
}

/**
 * 点云主轴分析
 * @returns {{ mean:number[], axes:number[][], values:number[] }} axes 的第 j 列 = 第 j 主轴
 */
export function pcaCloud(xyz) {
  const n = xyz.length / 3;
  const c = centroidOfCloud(xyz);
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (let i = 0; i < xyz.length; i += 3) {
    const dx = xyz[i] - c[0], dy = xyz[i + 1] - c[1], dz = xyz[i + 2] - c[2];
    xx += dx * dx; xy += dx * dy; xz += dx * dz;
    yy += dy * dy; yz += dy * dz; zz += dz * dz;
  }
  xx /= n; xy /= n; xz /= n; yy /= n; yz /= n; zz /= n;
  const eig = jacobiSym3([xx, xy, xz, xy, yy, yz, xz, yz, zz]);
  const order = [0, 1, 2].sort((a, b) => eig.values[b] - eig.values[a]);
  const axes = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let j = 0; j < 3; j++) {
    const k = order[j];
    for (let i = 0; i < 3; i++) axes[i][j] = eig.vectors[i][k];
  }
  return { mean: c, axes, values: order.map((k) => eig.values[k]) };
}

/** 3×3 转置 */
export function transpose3(R) {
  return [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
}

/** 3×3 乘法 */
export function mul3(A, B) {
  const r = new Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    }
  }
  return r;
}

/** 3×3 行列式 */
export function det3(R) {
  return R[0] * (R[4] * R[8] - R[5] * R[7])
    - R[1] * (R[3] * R[8] - R[5] * R[6])
    + R[2] * (R[3] * R[7] - R[4] * R[6]);
}

/** 主轴列向量 → 3×3 矩阵 */
export function rotFromAxes(axes) {
  const R = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R[i * 3 + j] = axes[i][j];
  return R;
}

/** 8 个对角符号矩阵（主轴正负二义性） */
export const SIGN8 = (() => {
  const out = [];
  for (let m = 0; m < 8; m++) {
    out.push([(m & 1) ? -1 : 1, 0, 0, 0, (m & 2) ? -1 : 1, 0, 0, 0, (m & 4) ? -1 : 1]);
  }
  return out;
})();

/**
 * 48 个轴对齐变换（24 纯旋转 + 24 镜像）
 * 注意：仅用于「零件朝向是按轴摆放」的常见情形，任意角度靠 PCA 候选处理
 */
export const ROT48 = (() => {
  const out = [];
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const p of perms) {
    for (let mask = 0; mask < 8; mask++) {
      const s = [(mask & 1) ? -1 : 1, (mask & 2) ? -1 : 1, (mask & 4) ? -1 : 1];
      const R = new Array(9).fill(0);
      for (let r = 0; r < 3; r++) R[r * 3 + p[r]] = s[r];
      out.push(R);
    }
  }
  return out;
})();

/**
 * PCA 粗配准候选：把 src 主轴对齐到 dst 主轴（只保留纯旋转候选）
 * @returns {number[][]} 3×3 旋转矩阵数组
 */
export function pcaCandidates(srcAxes, dstAxes) {
  const Asrc = rotFromAxes(srcAxes);
  const Adst = rotFromAxes(dstAxes);
  const out = [];
  for (const S of SIGN8) {
    const R = mul3(mul3(Adst, S), transpose3(Asrc));
    if (det3(R) < 0) continue;   // 排除镜像
    out.push(R);
  }
  return out;
}

/**
 * Kabsch：求把 P 最优对齐到 Q 的刚体变换
 * @param {number[]} P 扁平点数组（将被变换）
 * @param {number[]} Q 扁平点数组（目标）
 * @returns {number[]|null} 3×4 矩阵
 */
export function kabsch(P, Q) {
  const n = P.length / 3;
  if (n < 3) return null;

  let pcx = 0, pcy = 0, pcz = 0, qcx = 0, qcy = 0, qcz = 0;
  for (let i = 0; i < n; i++) {
    pcx += P[i * 3]; pcy += P[i * 3 + 1]; pcz += P[i * 3 + 2];
    qcx += Q[i * 3]; qcy += Q[i * 3 + 1]; qcz += Q[i * 3 + 2];
  }
  pcx /= n; pcy /= n; pcz /= n; qcx /= n; qcy /= n; qcz /= n;

  // H = Σ (p−p̄)(q−q̄)ᵀ
  const H = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const px = P[i * 3] - pcx, py = P[i * 3 + 1] - pcy, pz = P[i * 3 + 2] - pcz;
    const qx = Q[i * 3] - qcx, qy = Q[i * 3 + 1] - qcy, qz = Q[i * 3 + 2] - qcz;
    H[0] += px * qx; H[1] += px * qy; H[2] += px * qz;
    H[3] += py * qx; H[4] += py * qy; H[5] += py * qz;
    H[6] += pz * qx; H[7] += pz * qy; H[8] += pz * qz;
  }

  // M = HᵀH（对称）→ 特征分解
  const M = [
    H[0] * H[0] + H[3] * H[3] + H[6] * H[6],
    H[0] * H[1] + H[3] * H[4] + H[6] * H[7],
    H[0] * H[2] + H[3] * H[5] + H[6] * H[8],
    H[0] * H[1] + H[3] * H[4] + H[6] * H[7],
    H[1] * H[1] + H[4] * H[4] + H[7] * H[7],
    H[1] * H[2] + H[4] * H[5] + H[7] * H[8],
    H[0] * H[2] + H[3] * H[5] + H[6] * H[8],
    H[1] * H[2] + H[4] * H[5] + H[7] * H[8],
    H[2] * H[2] + H[5] * H[5] + H[8] * H[8],
  ];
  const eig = jacobiSym3(M);
  const order = [0, 1, 2].sort((a, b) => eig.values[b] - eig.values[a]);
  const V = [[], [], []];
  for (let j = 0; j < 3; j++) {
    const k = order[j];
    for (let i = 0; i < 3; i++) V[i][j] = eig.vectors[i][k];
  }
  const sv = order.map((k) => Math.sqrt(Math.max(0, eig.values[k])));
  const smax = sv[0] || 1;

  // U 的列 = H·V_j / s_j
  const U = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let j = 0; j < 3; j++) {
    const s = sv[j];
    if (s <= smax * 1e-10) {
      U[0][j] = j === 0 ? 1 : 0;
      U[1][j] = j === 1 ? 1 : 0;
      U[2][j] = j === 2 ? 1 : 0;
      continue;
    }
    for (let i = 0; i < 3; i++) {
      U[i][j] = (H[i * 3] * V[0][j] + H[i * 3 + 1] * V[1][j] + H[i * 3 + 2] * V[2][j]) / s;
    }
  }

  const buildR = () => {
    const R = new Array(9);
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        R[i * 3 + j] = V[i][0] * U[j][0] + V[i][1] * U[j][1] + V[i][2] * U[j][2];
      }
    }
    return R;
  };
  let R = buildR();
  // 行列式必须 +1
  if (det3(R) < 0) {
    for (let i = 0; i < 3; i++) V[i][2] = -V[i][2];
    R = buildR();
  }

  const t = [
    qcx - (R[0] * pcx + R[1] * pcy + R[2] * pcz),
    qcy - (R[3] * pcx + R[4] * pcy + R[5] * pcz),
    qcz - (R[6] * pcx + R[7] * pcy + R[8] * pcz),
  ];
  return [R[0], R[1], R[2], t[0], R[3], R[4], R[5], t[1], R[6], R[7], R[8], t[2]];
}

/** 统计：均值 / RMS / 最大 / 分位数 */
export function stats(values) {
  const n = values.length;
  if (!n) return { count: 0, mean: 0, rms: 0, max: 0, min: 0, p50: 0, p95: 0, p99: 0, std: 0 };
  let sum = 0, sum2 = 0, max = -Infinity, min = Infinity;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    sum += v; sum2 += v * v;
    if (v > max) max = v;
    if (v < min) min = v;
  }
  const mean = sum / n;
  const sorted = Array.from(values).sort((a, b) => a - b);
  const pick = (p) => sorted[Math.min(n - 1, Math.max(0, Math.floor(p * (n - 1))))];
  let varSum = 0;
  for (let i = 0; i < n; i++) { const d = values[i] - mean; varSum += d * d; }
  return {
    count: n,
    mean,
    rms: Math.sqrt(sum2 / n),
    std: Math.sqrt(varSum / n),
    max,
    min,
    p50: pick(0.50),
    p95: pick(0.95),
    p99: pick(0.99),
  };
}
