/**
 * material.mjs —— 材料体积差 + 空间定位
 *
 * 回答工程上的两个问题：
 *   ① 多了多少材料、少了多少材料（精确体积，B-rep 布尔）
 *   ② 具体在哪个位置（对布尔结果做空间聚类，输出区域中心与包围盒）
 */

export class Material {
  constructor(kernel) {
    this.k = kernel;
  }

  /**
   * 材料体积差 + 区域定位
   * @param {object} reference 参考形状（模板）
   * @param {object} test 被测形状（已配准）
   * @param {object} [opts]
   * @param {number} [opts.clusterCell=0] 聚类网格尺寸，0 表示按包围盒自动
   * @param {number} [opts.minClusterPoints=8] 最小区域点数（过滤噪声）
   * @param {number} [opts.regionDeflection=0.2] 区域采样精度
   */
  diff(reference, test, opts) {
    opts = opts || {};
    const bool = this.k.boolean;
    const measure = this.k.measure;

    const vRef = measure.volume(reference);
    const vTest = measure.volume(test);

    const commonShape = bool.common(reference, test);
    const extraShape = bool.cut(test, reference);
    const missingShape = bool.cut(reference, test);

    const vCommon = measure.volume(commonShape);
    const vExtra = measure.volume(extraShape);
    const vMissing = measure.volume(missingShape);

    // 体积守恒检验（布尔正确性的自检指标）
    const balanceError = Math.max(
      Math.abs((vCommon + vExtra) - vTest),
      Math.abs((vCommon + vMissing) - vRef)
    );

    const defl = opts.regionDeflection == null ? 0.2 : opts.regionDeflection;
    const extraRegions = this._regions(extraShape, defl, opts);
    const missingRegions = this._regions(missingShape, defl, opts);

    return {
      referenceVolume: vRef,
      testVolume: vTest,
      commonVolume: vCommon,
      extraVolume: vExtra,
      missingVolume: vMissing,
      extraRatio: vRef > 0 ? vExtra / vRef : 0,
      missingRatio: vRef > 0 ? vMissing / vRef : 0,
      balanceError,
      relativeBalanceError: vRef > 0 ? balanceError / vRef : 0,
      extraRegions,
      missingRegions,
      shapes: { common: commonShape, extra: extraShape, missing: missingShape },
    };
  }

  /** 把布尔结果聚类成若干空间区域 */
  _regions(shape, defl, opts) {
    let cloud;
    try {
      cloud = this.k.sampler.surfacePoints(shape, { linearDeflection: defl });
    } catch (e) {
      return [];
    }
    if (!cloud || !cloud.count) return [];

    const pts = [];
    for (let i = 0; i < cloud.count; i++) {
      pts.push([cloud.xyz[i * 3], cloud.xyz[i * 3 + 1], cloud.xyz[i * 3 + 2]]);
    }

    // 网格聚类（27 邻域合并）
    let cell = opts.clusterCell || 0;
    if (!cell) {
      const bb = this.k.measure.bbox(shape);
      const span = Math.max(bb.size[0], bb.size[1], bb.size[2], 1);
      cell = Math.max(1, span / 12);
    }
    const grid = new Map();
    const clusters = [];
    for (const p of pts) {
      const gx = Math.floor(p[0] / cell), gy = Math.floor(p[1] / cell), gz = Math.floor(p[2] / cell);
      let found = null;
      for (let dx = -1; dx <= 1 && !found; dx++) {
        for (let dy = -1; dy <= 1 && !found; dy++) {
          for (let dz = -1; dz <= 1 && !found; dz++) {
            const k = (gx + dx) + ',' + (gy + dy) + ',' + (gz + dz);
            if (grid.has(k)) found = grid.get(k);
          }
        }
      }
      if (!found) {
        found = { sx: 0, sy: 0, sz: 0, n: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
        clusters.push(found);
      }
      found.sx += p[0]; found.sy += p[1]; found.sz += p[2]; found.n++;
      for (let d = 0; d < 3; d++) {
        if (p[d] < found.min[d]) found.min[d] = p[d];
        if (p[d] > found.max[d]) found.max[d] = p[d];
      }
      grid.set(gx + ',' + gy + ',' + gz, found);
    }

    const minPts = opts.minClusterPoints == null ? 8 : opts.minClusterPoints;
    const out = clusters
      .filter((c) => c.n >= minPts)
      .map((c) => ({
        center: [c.sx / c.n, c.sy / c.n, c.sz / c.n],
        pointCount: c.n,
        bbox: {
          min: c.min,
          max: c.max,
          size: [c.max[0] - c.min[0], c.max[1] - c.min[1], c.max[2] - c.min[2]],
        },
      }))
      .sort((a, b) => b.pointCount - a.pointCount);

    return out;
  }

  /** 每个实体的精确体积明细 */
  solidsReport(shape) {
    const solids = this.k.solids(shape);
    return solids.map((s, i) => ({
      index: i + 1,
      volume: this.k.measure.volume(s),
      area: this.k.measure.area(s),
      bbox: this.k.measure.bbox(s),
      centroid: this.k.measure.centroid(s),
    }));
  }
}

export default Material;
