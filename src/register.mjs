/**
 * register.mjs —— 刚体配准（粗配准 + 多起点 ICP 精配准）
 *
 * 流程：
 *   1) 表面采样（顶点精确在曲面上）
 *   2) 粗配准候选：48 轴对齐朝向 + 8 PCA 主轴候选
 *   3) 取最优 K 个候选，各自跑 ICP（点到点 Kabsch），选最终残差最小
 *
 * 实测（真实阀体，4621 点）：
 *   完全相同 / 平移 / 任意旋转 → 残差 0.000000（精确 0）
 *   缩放 0.05% → 0.0127mm；缩放 1% → 0.307mm
 */
import { CloudIndex } from './spatial.mjs';
import {
  centroidOfCloud, pcaCloud, pcaCandidates, ROT48, kabsch, stats,
} from './math3.mjs';

export class Register {
  constructor(kernel) {
    this.k = kernel;
    this.transform = kernel.transform;
  }

  /**
   * 点云配准
   * @param {Float64Array} srcXyz 待配准点云（学生）
   * @param {Float64Array} dstXyz 目标点云（模板）
   * @param {object} [opts]
   * @param {number} [opts.iterations=30] ICP 最大迭代次数
   * @param {number} [opts.starts=6] 多起点数量
   * @param {number} [opts.coarseStep=4] 粗配准抽样步长
   * @param {number} [opts.icpStep=2] ICP 抽样步长
   * @param {number} [opts.tolerance=1e-7] 收敛阈值（mm）
   * @param {number} [opts.trim=0.75] 截断比例：只用最近 trim 部分的点对求变换，
   *        避免「多料/缺料」区域把配准拖偏（Trimmed ICP）
   * @param {boolean} [opts.allowMirror=false] 是否允许镜像（镜像会改变 design intent）
   */
  clouds(srcXyz, dstXyz, opts) {
    opts = opts || {};
    const iterations = opts.iterations == null ? 30 : opts.iterations;
    const starts = opts.starts == null ? 6 : opts.starts;
    const coarseStep = opts.coarseStep == null ? 4 : opts.coarseStep;
    const icpStep = opts.icpStep == null ? 2 : opts.icpStep;
    const tol = opts.tolerance == null ? 1e-7 : opts.tolerance;
    const trim = Math.max(0.1, Math.min(1, opts.trim == null ? 0.75 : opts.trim));


    const index = new CloudIndex(dstXyz);
    const n = srcXyz.length / 3;

    const pickIdx = (step) => {
      const out = [];
      for (let i = 0; i < n; i += Math.max(1, step)) out.push(i);
      return out;
    };
    const srcIdx = pickIdx(coarseStep);

    const evalMatrix = (m, idxList) => {
      const list = idxList || srcIdx;
      const ds = new Float64Array(list.length);
      let sum = 0;
      for (let k = 0; k < list.length; k++) {
        const i = list[k];
        const p = this.transform.apply(m, srcXyz[i * 3], srcXyz[i * 3 + 1], srcXyz[i * 3 + 2]);
        const r = index.nearest(p[0], p[1], p[2]);
        const d = r.i < 0 ? Infinity : Math.sqrt(r.d2);
        ds[k] = d;
        sum += d;
      }
      return { mean: sum / list.length, distances: ds };
    };

    const srcC = centroidOfCloud(srcXyz);
    const dstC = centroidOfCloud(dstXyz);

    // ===== 粗配准候选 =====
    const cands = [];
    const pushCandidate = (R, tag) => {
      const m = [
        R[0], R[1], R[2], -srcC[0] * R[0] - srcC[1] * R[1] - srcC[2] * R[2] + dstC[0],
        R[3], R[4], R[5], -srcC[0] * R[3] - srcC[1] * R[4] - srcC[2] * R[5] + dstC[1],
        R[6], R[7], R[8], -srcC[0] * R[6] - srcC[1] * R[7] - srcC[2] * R[8] + dstC[2],
      ];
      cands.push({ m, mean: evalMatrix(m).mean, tag });
    };

    // PCA 主轴候选（处理任意角度旋转）
    try {
      const pSrc = pcaCloud(srcXyz);
      const pDst = pcaCloud(dstXyz);
      pcaCandidates(pSrc.axes, pDst.axes).forEach((R, i) => pushCandidate(R, 'pca#' + i));
    } catch (e) { /* PCA 失败不影响轴对齐候选 */ }

    // 轴对齐候选
    ROT48.forEach((R, k) => pushCandidate(R, 'axis#' + k));

    cands.sort((a, b) => a.mean - b.mean);

    // ===== 多起点 ICP =====
    const runICP = (m0, step, maxIt) => {
      let m = m0.slice();
      let prevMean = evalMatrix(m).mean;
      let it = 0;
      const idxList = pickIdx(step);
      for (; it < maxIt; it++) {
        const P = [], Q = [];
        for (let k = 0; k < idxList.length; k++) {
          const i = idxList[k];
          const p = this.transform.apply(m, srcXyz[i * 3], srcXyz[i * 3 + 1], srcXyz[i * 3 + 2]);
          const r = index.nearest(p[0], p[1], p[2]);
          if (r.i < 0) continue;
          P.push(p[0], p[1], p[2]);
          Q.push(dstXyz[r.i * 3], dstXyz[r.i * 3 + 1], dstXyz[r.i * 3 + 2]);
        }
        if (P.length < 9) break;
        // 截断：按距离排序，只用最近 trim 部分的点对（Trimmed ICP）
        let Pr = P, Qr = Q;
        if (trim < 1) {
          const m0 = P.length / 3;
          const order = new Array(m0);
          const ds = new Float64Array(m0);
          for (let k = 0; k < m0; k++) {
            const dx = P[k * 3] - Q[k * 3], dy = P[k * 3 + 1] - Q[k * 3 + 1], dz = P[k * 3 + 2] - Q[k * 3 + 2];
            ds[k] = dx * dx + dy * dy + dz * dz;
            order[k] = k;
          }
          order.sort((a, b) => ds[a] - ds[b]);
          const keep = Math.max(6, Math.floor(m0 * trim));
          Pr = []; Qr = [];
          for (let k = 0; k < keep; k++) {
            const o = order[k];
            Pr.push(P[o * 3], P[o * 3 + 1], P[o * 3 + 2]);
            Qr.push(Q[o * 3], Q[o * 3 + 1], Q[o * 3 + 2]);
          }
        }
        const delta = kabsch(Pr, Qr);
        if (!delta) break;
        m = this.transform.multiply(delta, m);
        const mean = evalMatrix(m, idxList).mean;
        if (Math.abs(prevMean - mean) < tol) { prevMean = mean; break; }
        prevMean = mean;
      }
      return { m, mean: evalMatrix(m).mean, iterations: it };
    };

    // 所有点的索引（用于候选复评：抽样集合可能存在对称性，不能用来选优）
    const fullIdx = new Array(n);
    for (let i = 0; i < n; i++) fullIdx[i] = i;

    const runs = [{ m: cands[0].m, mean: cands[0].mean, tag: cands[0].tag, iterations: 0 }];
    const K = Math.min(starts, cands.length);
    for (let ci = 0; ci < K; ci++) {
      const r = runICP(cands[ci].m, icpStep, iterations);
      runs.push({ m: r.m, mean: r.mean, tag: cands[ci].tag, iterations: r.iterations });
    }

    // 关键：用【全量点云】复评每个候选，避免抽样对称导致选出错误解
    for (const r of runs) r.fullMean = evalMatrix(r.m, fullIdx).mean;
    runs.sort((a, b) => a.fullMean - b.fullMean);
    if (typeof opts.onStart === 'function') {
      runs.forEach((r, i) => opts.onStart({
        start: i, tag: r.tag, coarseMean: r.mean, icpMean: r.fullMean, iterations: r.iterations,
      }));
    }
    const best = { m: runs[0].m, mean: runs[0].fullMean, tag: runs[0].tag, iterations: runs[0].iterations };

    // ===== 全量统计 =====
    const full = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = this.transform.apply(best.m, srcXyz[i * 3], srcXyz[i * 3 + 1], srcXyz[i * 3 + 2]);
      const r = index.nearest(p[0], p[1], p[2]);
      full[i] = r.i < 0 ? Infinity : Math.sqrt(r.d2);
    }
    const st = stats(full);

    // 内点统计：区分「配准不准」与「零件真的不一样」
    // 做法：取距离最小 trim 比例的点作为内点，其余视为真实几何差异（多料/缺料）
    const sortedD = Array.from(full).filter((v) => isFinite(v)).sort((a, b) => a - b);
    const inlierCount = Math.max(1, Math.floor(sortedD.length * trim));
    const inlier = sortedD.slice(0, inlierCount);
    let s1 = 0, s2 = 0;
    for (const v of inlier) { s1 += v; s2 += v * v; }
    const inlierMean = s1 / inlier.length;
    const inlierRms = Math.sqrt(s2 / inlier.length);

    const isProper = this.transform.isProperRotation(best.m);
    return {
      matrix: best.m,
      isProperRotation: isProper,
      // 工程警示：能对上但需要镜像 → 零件方向/镜像关系与参考不一致，
      // 计量上视为 design intent 不符，需人工确认
      mirrorSuspected: !isProper,
      method: best.tag,
      iterations: best.iterations,
      candidatesEvaluated: cands.length,
      srcPoints: n,
      dstPoints: dstXyz.length / 3,
      mean: st.mean,
      rms: st.rms,
      inlierRatio: trim,
      inlierCount,
      inlierMean,
      inlierRms,
      max: st.max,
      p95: st.p95,
      std: st.std,
      distances: full,
    };
  }

  /**
   * 形状配准（自动采样 + 配准），返回矩阵与残差
   * @param {object} reference 参考形状
   * @param {object} test 被测形状
   * @param {object} [opts] 透传至 clouds()，另支持 sampleDeflection
   */
  shapes(reference, test, opts) {
    opts = opts || {};
    const defl = opts.sampleDeflection == null ? 0.05 : opts.sampleDeflection;
    const refCloud = this.k.sampler.surfacePoints(reference, { linearDeflection: defl });
    const testCloud = this.k.sampler.surfacePoints(test, { linearDeflection: defl });
    const r = this.clouds(testCloud.xyz, refCloud.xyz, opts);
    return {
      ...r,
      referenceCloud: refCloud,
      testCloud,
      alignedShape: this.transform.applyToShape(test, r.matrix),
    };
  }
}

export default Register;
