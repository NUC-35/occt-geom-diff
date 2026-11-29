/**
 * deviation.mjs —— 有符号偏差场（GOM Inspect 风格）
 *
 * 专业定义：
 *   + 偏差 = 被测表面在参考实体之外 → 材料超出（多料）
 *   − 偏差 = 被测表面在参考实体之内 → 材料不足（缺料）
 *
 * 计算方式：
 *   对被测表面采样点，用 BRepExtrema 精确求到参考 B-rep 的最短距离，
 *   再用 BRepClass3d_SolidClassifier 判定内外，得到符号。
 *   标注：
 *   【符号统一性】表面点距离参考很近时内外判定不稳定，故 |d| < 表面容差
 *               的点记为 'on'（视为合格，符号取 0）。
 */
import { stats } from './math3.mjs';

export class Deviation {
  constructor(kernel) {
    this.k = kernel;
  }

  /**
   * 计算有符号偏差场
   * @param {object} reference 参考形状（模板）
   * @param {object} test 被测形状（已配准到参考坐标系）
   * @param {object} [opts]
   * @param {number} [opts.spacing=1.0] UV 网格点间距（mm），越小越密
   * @param {number} [opts.linearDeflection=0.1] 退化为三角顶点采样时的剖分偏差
   * @param {number} [opts.surfaceTolerance=1e-4] 判定「在表面上」的距离容差（mm）
   * @param {number} [opts.maxSamples=20000] 最大采样点数（性能保护）
   * @returns {object}
   */
  field(reference, test, opts) {
    opts = opts || {};
    const defl = opts.linearDeflection == null ? 0.1 : opts.linearDeflection;
    const spacing = opts.spacing == null ? 1.0 : opts.spacing;
    const surfTol = opts.surfaceTolerance == null ? 1e-4 : opts.surfaceTolerance;
    const maxSamples = opts.maxSamples == null ? 20000 : opts.maxSamples;

    // 优先用 UV 网格采样：点在真实曲面上且覆盖所有面（含平面）
    let cloud;
    try {
      cloud = this.k.sampler.surfaceGrid(test, { spacing });
      if (!cloud.count) throw new Error('UV 采样为空');
    } catch (e) {
      cloud = this.k.sampler.surfacePoints(test, { linearDeflection: defl });
      cloud.fallbackReason = e.message;
    }
    let xyz = cloud.xyz;
    let step = 1;
    if (cloud.count > maxSamples) {
      step = Math.ceil(cloud.count / maxSamples);
    }

    const pts = [];
    const signed = [];
    const unsigned = [];
    const t0 = Date.now();

    for (let i = 0; i < cloud.count; i += step) {
      const p = [xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]];
      const d = this.k.measure.distancePointToSurface(p, reference);
      if (!isFinite(d)) continue;
      let sign = 0;
      if (d > surfTol) {
        const where = this.k.measure.classifyPoint(p, reference, surfTol);
        if (where === 'out') sign = 1;          // 表面在参考之外 → 多料
        else if (where === 'in') sign = -1;     // 表面在参考之内 → 缺料
      }
      pts.push(p);
      unsigned.push(d);
      signed.push(d * sign);
    }

    const elapsed = Date.now() - t0;
    const absStats = stats(Float64Array.from(unsigned));
    const signedStats = stats(Float64Array.from(signed));

    return {
      samples: pts.length,
      sampledFrom: cloud.count,
      sampleStep: step,
      deflection: defl,
      spacing,
      samplingMethod: cloud.method,
      elapsedMs: elapsed,
      points: pts,
      unsigned,
      signed,
      abs: absStats,
      signedAbs: signedStats,
      extraCount: signed.filter((v) => v > 0).length,
      missingCount: signed.filter((v) => v < 0).length,
      onCount: signed.filter((v) => v === 0).length,
    };
  }

  /**
   * 公差判定（工程用）
   * @param {object} field field() 的返回值
   * @param {object} spec
   * @param {number} [spec.upper=0.1] 正公差（允许多料，mm）
   * @param {number} [spec.lower=-0.1] 负公差（允许缺料，mm）
   * @returns {object}
   */
  tolerance(field, spec) {
    spec = spec || {};
    const upper = spec.upper == null ? 0.1 : spec.upper;
    const lower = spec.lower == null ? -0.1 : spec.lower;
    const s = field.signed;

    let within = 0, over = 0, under = 0;
    const overPoints = [];
    const underPoints = [];
    for (let i = 0; i < s.length; i++) {
      const v = s[i];
      if (v > upper) { over++; overPoints.push({ point: field.points[i], deviation: v }); }
      else if (v < lower) { under++; underPoints.push({ point: field.points[i], deviation: v }); }
      else within++;
    }
    const total = s.length || 1;
    return {
      upper,
      lower,
      total: s.length,
      withinCount: within,
      overCount: over,
      underCount: under,
      withinRatio: within / total,
      overRatio: over / total,
      underRatio: under / total,
      verdict: (over + under) === 0 ? 'PASS' : 'FAIL',
      overPoints,
      underPoints,
    };
  }

  /**
   * 偏差直方图（用于色标 / 报告）
   * @param {object} field
   * @param {number} [bins=21]
   * @param {number} [range] 对称范围（mm），默认按 p99 取整
   */
  histogram(field, bins, range) {
    bins = bins || 21;
    const s = field.signed;
    let R = range;
    if (!R) {
      const p = Math.max(Math.abs(field.signedAbs.p99), Math.abs(field.signedAbs.min), 1e-6);
      // 取「好看的」档位
      const mag = Math.pow(10, Math.floor(Math.log10(p)));
      R = Math.ceil(p / mag) * mag;
    }
    const edges = [];
    for (let i = 0; i <= bins; i++) edges.push(-R + (2 * R * i) / bins);
    const counts = new Array(bins).fill(0);
    for (let i = 0; i < s.length; i++) {
      const v = s[i] + R;
      let b = Math.floor((v / (2 * R)) * bins);
      if (b < 0) b = 0;
      if (b >= bins) b = bins - 1;
      counts[b]++;
    }
    return { range: R, bins, edges, counts };
  }
}

export default Deviation;
