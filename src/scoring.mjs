/**
 * scoring.mjs —— 区域式评分引擎
 *
 * 评分的工程语义（和「表面偏差统计」完全不同）：
 *
 *   给定一个【评分区域】R（可以是一个零件、一个特征、一块局部空间），
 *   判断被测件在该区域内是否与参考件「重合」：
 *
 *     extra   = volume((test − reference) ∩ R)   区域内多出来的材料
 *     missing = volume((reference − test) ∩ R)   区域内缺少的材料
 *     ref     = volume(reference ∩ R)            区域内应有材料
 *
 *     mismatchRatio = (extra + missing) / ref    区域内「不重合」比例
 *     pass = mismatchRatio ≤ toleranceRatio
 *
 *   区域内基本重合 → 得分；不重合 → 不得分（并可给出具体差了多少）。
 *
 * 这样评分的判定是「这块地方像不像」，而不是「平均偏差多少」，
 * 更符合「模型能不能重合」的直觉，也不是一堆统计数字。
 *
 * 区域支持两种语义：
 *   - 实心区域（如某个零件、某个凸台）：区域内应当有材料
 *   - 空腔区域（如某个孔、某个槽位）：区域内应当是空的
 *     空腔区域用 kind:'void'，此时分母改用【参考件在该区域外的包围体积】估计，
 *     实际实现为：用区域体积作为分母，并判断 test 在区域内是否有材料。
 */

export class Scoring {
  constructor(kernel) {
    this.k = kernel;
  }

  /* ================= 区域几何 ================= */

  /**
   * 把区域定义转成一个 B-rep 实体（用于布尔求交）
   * 支持：
   *   { type:'box', min:[x,y,z], max:[x,y,z] }
   *   { type:'sphere', center:[x,y,z], radius }
   *   { type:'cylinder', center:[x,y,z], radius, height, axis? }
   */
  makeRegionShape(region) {
    const oc = this.k.oc;
    const t = this.k.transform;

    if (region.type === 'box') {
      const [x0, y0, z0] = region.min;
      const [x1, y1, z1] = region.max;
      const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), dz = Math.abs(z1 - z0);
      if (dx < 1e-9 || dy < 1e-9 || dz < 1e-9) throw new Error('区域尺寸退化: ' + JSON.stringify(region));
      const box = new oc.BRepPrimAPI_MakeBox_1(dx, dy, dz).Shape();
      return t.applyToShape(box, t.translation(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)));
    }

    if (region.type === 'sphere') {
      const sph = new oc.BRepPrimAPI_MakeSphere_1(region.radius).Shape();
      return t.applyToShape(sph, t.translation(region.center[0], region.center[1], region.center[2]));
    }

    if (region.type === 'cylinder') {
      const cyl = new oc.BRepPrimAPI_MakeCylinder_1(region.radius, region.height).Shape();
      let s = cyl;
      const axis = region.axis || [0, 0, 1];
      // 默认沿 +Z，从 center 底部起
      if (!(axis[0] === 0 && axis[1] === 0 && axis[2] === 1)) {
        const rot = t.rotation(axis, 0); // 占位，下面用 gp_Trsf 直接构造更稳
        s = cyl;
      }
      return t.applyToShape(s, t.translation(region.center[0], region.center[1], region.center[2]));
    }

    throw new Error('不支持的区域类型: ' + region.type);
  }

  /** 区域包围盒 */
  regionBBox(region) {
    if (region.type === 'box') {
      return {
        min: [Math.min(region.min[0], region.max[0]), Math.min(region.min[1], region.max[1]), Math.min(region.min[2], region.max[2])],
        max: [Math.max(region.min[0], region.max[0]), Math.max(region.min[1], region.max[1]), Math.max(region.min[2], region.max[2])],
      };
    }
    if (region.type === 'sphere') {
      const c = region.center, r = region.radius;
      return { min: [c[0] - r, c[1] - r, c[2] - r], max: [c[0] + r, c[1] + r, c[2] + r] };
    }
    if (region.type === 'cylinder') {
      const c = region.center, r = region.radius, h = region.height;
      return { min: [c[0] - r, c[1] - r, c[2]], max: [c[0] + r, c[1] + r, c[2] + h] };
    }
    throw new Error('未知区域类型');
  }

  /* ================= 自动生成区域 ================= */

  /**
   * 按实体自动生成评分区域（每个零件一个区域，用其包围盒稍微外扩）
   * @param {object} shape 参考形状
   * @param {object} [opts]
   * @param {number} [opts.expand=0] 外扩量（mm）
   * @param {number} [opts.minVolume=1e-6] 小于该体积的实体忽略
   */
  autoRegionsFromSolids(shape, opts) {
    opts = opts || {};
    const expand = opts.expand || 0;
    const minVolume = opts.minVolume == null ? 1e-6 : opts.minVolume;
    const solids = this.k.solids(shape);
    const out = [];
    solids.forEach((s, i) => {
      const v = this.k.measure.volume(s);
      if (Math.abs(v) < minVolume) return;
      const bb = this.k.measure.bbox(s);
      out.push({
        id: 'solid-' + (i + 1),
        name: '零件 ' + (i + 1),
        type: 'box',
        kind: 'solid',
        min: [bb.min[0] - expand, bb.min[1] - expand, bb.min[2] - expand],
        max: [bb.max[0] + expand, bb.max[1] + expand, bb.max[2] + expand],
        solidIndex: i + 1,
        referenceVolume: v,
      });
    });
    return out;
  }

  /**
   * 按包围盒网格切分生成区域（用于「这一片区域做对了吗」的判分）
   * @param {object} shape
   * @param {number[]} divisions [nx, ny, nz]
   */
  gridRegions(shape, divisions) {
    const [nx, ny, nz] = divisions || [2, 2, 2];
    const bb = this.k.measure.bbox(shape);
    const out = [];
    const dx = (bb.max[0] - bb.min[0]) / nx;
    const dy = (bb.max[1] - bb.min[1]) / ny;
    const dz = (bb.max[2] - bb.min[2]) / nz;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        for (let k = 0; k < nz; k++) {
          const min = [bb.min[0] + i * dx, bb.min[1] + j * dy, bb.min[2] + k * dz];
          const max = [min[0] + dx, min[1] + dy, min[2] + dz];
          out.push({
            id: 'grid-' + i + '-' + j + '-' + k,
            name: '区域 ' + (i + 1) + '-' + (j + 1) + '-' + (k + 1),
            type: 'box',
            kind: 'solid',
            min, max,
          });
        }
      }
    }
    return out;
  }

  /* ================= 评分主体 ================= */

  /**
   * 对一组区域评分
   * @param {object} reference 参考形状（模板，未变换）
   * @param {object} test 被测形状（已配准到参考坐标系）
   * @param {Array} regions 区域列表，每项含 id/name/points/type/... 
   * @param {object} [opts]
   * @param {number} [opts.toleranceRatio=0.02] 允许的不重合比例（2%）
   * @param {number} [opts.minPoints=0] 区域最小体积（mm³），小于则跳过
   * @param {object} [opts.precomputed] 复用已算好的 material.diff 结果（省一次布尔）
   * @returns {{ totalPoints, earnedPoints, regions:Array, summary:object }}
   */
  evaluate(reference, test, regions, opts) {
    opts = opts || {};
    const tol = opts.toleranceRatio == null ? 0.02 : opts.toleranceRatio;
    const measure = this.k.measure;
    const bool = this.k.boolean;

    // 全局先算一次：多料 / 缺料
    let diff = opts.precomputed;
    if (!diff) {
      const extraShape = bool.cut(test, reference);
      const missingShape = bool.cut(reference, test);
      diff = {
        extraShape,
        missingShape,
        extraVolume: measure.volume(extraShape),
        missingVolume: measure.volume(missingShape),
      };
    }

    const results = [];
    let totalPoints = 0;
    let earnedPoints = 0;

    for (const region of regions) {
      const points = region.points == null ? 1 : region.points;
      totalPoints += points;
      const rec = {
        id: region.id,
        name: region.name || region.id,
        points,
        kind: region.kind || 'solid',
        requirement: region.requirement || '',
      };
      try {
        const rShape = this.makeRegionShape(region);
        const bb = this.regionBBox(region);
        rec.center = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
        rec.size = [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]];

        // 区域内应有材料
        const refInRegion = measure.volume(bool.common(reference, rShape));
        // 区域内多余 / 缺失
        const extraInRegion = measure.volume(bool.common(diff.extraShape, rShape));
        const missingInRegion = measure.volume(bool.common(diff.missingShape, rShape));
        // 区域内被测材料
        const testInRegion = measure.volume(bool.common(test, rShape));

        // 分母：实心区域用参考材料体积；空腔区域用区域体积
        const regionVol = Math.abs(bb.max[0] - bb.min[0]) * Math.abs(bb.max[1] - bb.min[1]) * Math.abs(bb.max[2] - bb.min[2]);
        let denom;
        if (rec.kind === 'void') denom = Math.max(regionVol, 1e-6);
        else denom = Math.max(refInRegion, regionVol * 1e-6, 1e-6);

        const mismatch = extraInRegion + missingInRegion;
        const mismatchRatio = mismatch / denom;
        const pass = mismatchRatio <= tol;

        rec.referenceVolume = refInRegion;
        rec.testVolume = testInRegion;
        rec.extraVolume = extraInRegion;
        rec.missingVolume = missingInRegion;
        rec.regionVolume = regionVol;
        rec.mismatchVolume = mismatch;
        rec.mismatchRatio = mismatchRatio;
        rec.toleranceRatio = tol;
        rec.pass = pass;
        rec.earnedPoints = pass ? points : 0;
        rec.overlapRatio = denom > 0 ? Math.max(0, 1 - mismatchRatio) : 0;
        earnedPoints += rec.earnedPoints;

        try { rShape.delete && rShape.delete(); } catch (_) { }
      } catch (e) {
        rec.error = e.message;
        rec.pass = false;
        rec.earnedPoints = 0;
      }
      results.push(rec);
    }

    const passed = results.filter((r) => r.pass).length;
    return {
      totalPoints,
      earnedPoints,
      scoreRatio: totalPoints > 0 ? earnedPoints / totalPoints : 0,
      regions: results,
      summary: {
        regionCount: results.length,
        passedCount: passed,
        failedCount: results.length - passed,
        passRatio: results.length ? passed / results.length : 0,
        toleranceRatio: tol,
      },
    };
  }

  /**
   * 便捷：区域评分 + 生成「得分点提示」
   * 输出每个区域的中文说明，供前端在模型上打标签
   */
  evaluateWithHints(reference, test, regions, opts) {
    const res = this.evaluate(reference, test, regions, opts);
    res.hints = res.regions.map((r) => {
      const pct = (r.mismatchRatio * 100);
      let text;
      if (r.pass) {
        text = r.kind === 'void'
          ? '这块空腔做对了'
          : '这块形状和标准一致';
      } else {
        const parts = [];
        if (r.missingVolume > r.extraVolume) parts.push('缺料 ' + r.missingVolume.toFixed(1) + ' mm³');
        else parts.push('多料 ' + r.extraVolume.toFixed(1) + ' mm³');
        text = parts.join('，') + '（不重合 ' + pct.toFixed(1) + '%，上限 ' + (r.toleranceRatio * 100).toFixed(1) + '%）';
      }
      return {
        id: r.id,
        name: r.name,
        center: r.center,
        pass: r.pass,
        earnedPoints: r.earnedPoints,
        points: r.points,
        text,
        requirement: r.requirement,
        detail: {
          mismatchVolume: r.mismatchVolume,
          mismatchRatio: r.mismatchRatio,
          extraVolume: r.extraVolume,
          missingVolume: r.missingVolume,
          referenceVolume: r.referenceVolume,
        },
      };
    });
    return res;
  }
}

export default Scoring;
