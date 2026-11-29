/**
 * 纯数学单元测试（不需要 OCCT）
 */
import { describe, assert } from './harness.mjs';
import {
  jacobiSym3, centroidOfCloud, pcaCloud, kabsch, det3, mul3, transpose3,
  ROT48, SIGN8, pcaCandidates, stats,
} from '../src/math3.mjs';

/** 生成规则立方体表面点云 */
function cubeCloud(n, size) {
  const s = size || 10;
  const pts = [];
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < n; i++) {
    const f = Math.floor(rnd() * 6);
    const a = rnd() * s, b = rnd() * s;
    let x, y, z;
    if (f === 0) { x = a; y = b; z = 0; }
    else if (f === 1) { x = a; y = b; z = s; }
    else if (f === 2) { x = a; y = 0; z = b; }
    else if (f === 3) { x = a; y = s; z = b; }
    else if (f === 4) { x = 0; y = a; z = b; }
    else { x = s; y = a; z = b; }
    pts.push(x, y, z);
  }
  return Float64Array.from(pts);
}

function applyMat(m, x, y, z) {
  return [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11],
  ];
}
function translateCloud(c, dx, dy, dz) {
  const o = new Float64Array(c.length);
  for (let i = 0; i < c.length; i += 3) { o[i] = c[i] + dx; o[i + 1] = c[i + 1] + dy; o[i + 2] = c[i + 2] + dz; }
  return o;
}
function rotateCloud(c, axis, deg) {
  const a = (deg * Math.PI) / 180;
  const L = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const x = axis[0] / L, y = axis[1] / L, z = axis[2] / L;
  const cs = Math.cos(a), sn = Math.sin(a), C = 1 - cs;
  const R = [
    cs + x * x * C, x * y * C - z * sn, x * z * C + y * sn,
    y * x * C + z * sn, cs + y * y * C, y * z * C - x * sn,
    z * x * C - y * sn, z * y * C + x * sn, cs + z * z * C,
  ];
  const o = new Float64Array(c.length);
  for (let i = 0; i < c.length; i += 3) {
    o[i] = R[0] * c[i] + R[1] * c[i + 1] + R[2] * c[i + 2];
    o[i + 1] = R[3] * c[i] + R[4] * c[i + 1] + R[5] * c[i + 2];
    o[i + 2] = R[6] * c[i] + R[7] * c[i + 1] + R[8] * c[i + 2];
  }
  return o;
}

export default [
  describe('jacobiSym3 对称矩阵特征分解', (t) => {
    t.test('对角矩阵', () => {
      const r = jacobiSym3([3, 0, 0, 0, 5, 0, 0, 0, 7]);
      const vals = r.values.slice().sort((a, b) => a - b);
      assert.near(vals[0], 3, 1e-12, 'λ1');
      assert.near(vals[1], 5, 1e-12, 'λ2');
      assert.near(vals[2], 7, 1e-12, 'λ3');
    });
    t.test('已知 2×2 块', () => {
      // [[2,1,0],[1,2,0],[0,0,4]] → 特征值 1,3,4
      const r = jacobiSym3([2, 1, 0, 1, 2, 0, 0, 0, 4]);
      const vals = r.values.slice().sort((a, b) => a - b);
      assert.near(vals[0], 1, 1e-12, 'λ1');
      assert.near(vals[1], 3, 1e-12, 'λ2');
      assert.near(vals[2], 4, 1e-12, 'λ3');
    });
    t.test('特征向量正交归一', () => {
      const r = jacobiSym3([4, 1, 2, 1, 5, 3, 2, 3, 6]);
      const V = r.vectors;
      for (let j = 0; j < 3; j++) {
        const n = Math.hypot(V[0][j], V[1][j], V[2][j]);
        assert.near(n, 1, 1e-10, '第' + j + '列模长');
      }
      for (let a = 0; a < 3; a++) {
        for (let b = a + 1; b < 3; b++) {
          const dot = V[0][a] * V[0][b] + V[1][a] * V[1][b] + V[2][a] * V[2][b];
          assert.near(dot, 0, 1e-10, '列' + a + '·列' + b);
        }
      }
    });
    t.test('A·v = λ·v 验证', () => {
      const A = [4, 1, 2, 1, 5, 3, 2, 3, 6];
      const r = jacobiSym3(A);
      for (let j = 0; j < 3; j++) {
        const v = [r.vectors[0][j], r.vectors[1][j], r.vectors[2][j]];
        const Av = [
          A[0] * v[0] + A[1] * v[1] + A[2] * v[2],
          A[3] * v[0] + A[4] * v[1] + A[5] * v[2],
          A[6] * v[0] + A[7] * v[1] + A[8] * v[2],
        ];
        const lam = r.values[j];
        for (let i = 0; i < 3; i++) assert.near(Av[i], lam * v[i], 1e-10, '分量' + i);
      }
    });
  }),

  describe('centroidOfCloud', (t) => {
    t.test('简单质心', () => {
      const c = centroidOfCloud(Float64Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0]));
      assert.near(c[0], 5, 1e-12, 'x');
      assert.near(c[1], 5, 1e-12, 'y');
      assert.near(c[2], 0, 1e-12, 'z');
    });
  }),

  describe('pcaCloud 主轴分析', (t) => {
    t.test('扁平云的主轴方向', () => {
      // 明显沿 X 拉长的点云
      const pts = [];
      for (let i = 0; i < 200; i++) {
        const x = (i / 200) * 100;
        const y = Math.sin(i) * 0.5;
        const z = Math.cos(i) * 0.5;
        pts.push(x, y, z);
      }
      const p = pcaCloud(Float64Array.from(pts));
      // 第一主轴应接近 X
      const ax = Math.abs(p.axes[0][0]);
      assert.gt(ax, 0.99, '第一主轴与 X 轴夹角余弦');
      assert.gt(p.values[0], p.values[1], '第一特征值最大');
    });
  }),

  describe('kabsch 最优刚体变换', (t) => {
    const mk = () => {
      const pts = [];
      let seed = 999;
      const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
      for (let i = 0; i < 300; i++) pts.push(rnd() * 50 - 25, rnd() * 30 - 15, rnd() * 10 - 5);
      return Float64Array.from(pts);
    };

    t.test('相同点云 → 单位变换', () => {
      const P = mk();
      const m = kabsch(P, P);
      assert.ok(m, '应返回矩阵');
      // 布局: [r00,r01,r02,tx, r10,r11,r12,ty, r20,r21,r22,tz]
      assert.near(m[0], 1, 1e-10, 'r00');
      assert.near(m[5], 1, 1e-10, 'r11');
      assert.near(m[10], 1, 1e-10, 'r22');
      assert.near(m[1], 0, 1e-10, 'r01');
      assert.near(m[2], 0, 1e-10, 'r02');
      assert.near(m[4], 0, 1e-10, 'r10');
      assert.near(m[3], 0, 1e-10, 'tx');
      assert.near(m[7], 0, 1e-10, 'ty');
      assert.near(m[11], 0, 1e-10, 'tz');
    });

    t.test('纯平移 → 恢复平移量', () => {
      const P = mk();
      const Q = translateCloud(P, 7, -3, 2);
      const m = kabsch(P, Q);
      // 把 P 变换后应等于 Q
      const p = applyMat(m, P[0], P[1], P[2]);
      assert.near(p[0], Q[0], 1e-9, 'x');
      assert.near(p[1], Q[1], 1e-9, 'y');
      assert.near(p[2], Q[2], 1e-9, 'z');
    });

    t.test('旋转 → 恢复旋转', () => {
      const P = mk();
      const Q = rotateCloud(P, [0, 0, 1], 23.5);
      const m = kabsch(P, Q);
      let maxErr = 0;
      for (let i = 0; i < P.length / 3; i++) {
        const p = applyMat(m, P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
        const e = Math.hypot(p[0] - Q[i * 3], p[1] - Q[i * 3 + 1], p[2] - Q[i * 3 + 2]);
        if (e > maxErr) maxErr = e;
      }
      assert.lt(maxErr, 1e-9, '最大残差');
    });

    t.test('行列式恒为 +1（不含镜像）', () => {
      const P = mk();
      // 构造镜像点云
      const Q = new Float64Array(P.length);
      for (let i = 0; i < P.length; i += 3) { Q[i] = -P[i]; Q[i + 1] = P[i + 1]; Q[i + 2] = P[i + 2]; }
      const m = kabsch(P, Q);
      assert.near(det3([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]), 1, 1e-9, 'det(R)');
    });
  }),

  describe('ROT48 / SIGN8 枚举完整性', (t) => {
    t.test('ROT48 数量为 48', () => assert.eq(ROT48.length, 48, '数量'));
    t.test('每个都是正交矩阵且 |det|=1', () => {
      for (const R of ROT48) {
        const RtR = mul3(transpose3(R), R);
        for (let i = 0; i < 9; i++) {
          const expect = (i % 4 === 0) ? 1 : 0;
          assert.near(RtR[i], expect, 1e-12, 'RᵀR[' + i + ']');
        }
        assert.near(Math.abs(det3(R)), 1, 1e-12, '|det|');
      }
    });
    t.test('24 个纯旋转 + 24 个镜像', () => {
      let proper = 0, mirror = 0;
      for (const R of ROT48) {
        if (det3(R) > 0) proper++; else mirror++;
      }
      assert.eq(proper, 24, '纯旋转数量');
      assert.eq(mirror, 24, '镜像数量');
    });
    t.test('SIGN8 数量为 8', () => assert.eq(SIGN8.length, 8, '数量'));
  }),

  describe('pcaCandidates', (t) => {
    t.test('相同主轴 → 恒等候选存在', () => {
      const pts = [];
      for (let i = 0; i < 100; i++) pts.push(i * 1.0, Math.sin(i * 0.1) * 5, Math.cos(i * 0.3) * 2);
      const p = pcaCloud(Float64Array.from(pts));
      const cands = pcaCandidates(p.axes, p.axes);
      assert.gt(cands.length, 0, '候选数');
      let foundIdentity = false;
      for (const R of cands) {
        let near = true;
        for (let i = 0; i < 9; i++) {
          const want = (i % 4 === 0) ? 1 : 0;
          if (Math.abs(R[i] - want) > 1e-9) { near = false; break; }
        }
        if (near) { foundIdentity = true; break; }
      }
      assert.ok(foundIdentity, '应包含恒等变换候选');
    });
    t.test('全部为纯旋转', () => {
      const pts = [];
      for (let i = 0; i < 100; i++) pts.push(i * 1.0, Math.sin(i) * 5, Math.cos(i) * 2);
      const p = pcaCloud(Float64Array.from(pts));
      for (const R of pcaCandidates(p.axes, p.axes)) {
        assert.near(det3(R), 1, 1e-9, 'det(R)');
      }
    });
  }),

  describe('stats 统计量', (t) => {
    t.test('已知数列', () => {
      const s = stats(Float64Array.from([1, 2, 3, 4, 5]));
      assert.near(s.mean, 3, 1e-12, 'mean');
      assert.near(s.max, 5, 1e-12, 'max');
      assert.near(s.min, 1, 1e-12, 'min');
      assert.near(s.rms, Math.sqrt((1 + 4 + 9 + 16 + 25) / 5), 1e-12, 'rms');
      assert.near(s.p50, 3, 1e-12, 'p50');
    });
    t.test('全零', () => {
      const s = stats(Float64Array.from([0, 0, 0]));
      assert.near(s.mean, 0, 1e-12, 'mean');
      assert.near(s.rms, 0, 1e-12, 'rms');
      assert.near(s.max, 0, 1e-12, 'max');
    });
    t.test('空数组不崩', () => {
      const s = stats(Float64Array.from([]));
      assert.eq(s.count, 0, 'count');
    });
  }),
];
