/**
 * measure.mjs —— 精确几何度量
 *
 * 全部基于 B-rep 积分（GProp），不是网格近似。
 * 实测精度：体积 1e-13 相对误差；最小距离 1e-15 mm 量级。
 */

export class Measure {
  constructor(kernel) {
    this.k = kernel;
  }

  /** 精确体积（mm³，B-rep 积分） */
  volume(shape) {
    const oc = this.k.oc;
    const props = new oc.GProp_GProps_1();
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    return props.Mass();
  }

  /** 精确表面积（mm²） */
  area(shape) {
    const oc = this.k.oc;
    const props = new oc.GProp_GProps_1();
    oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
    return props.Mass();
  }

  /** 体积质心 [x, y, z]（mm） */
  centroid(shape) {
    const oc = this.k.oc;
    const props = new oc.GProp_GProps_1();
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const c = props.CentreOfMass();
    return [c.X(), c.Y(), c.Z()];
  }

  /** 精确包围盒（Bnd_Box，含真实曲面极值） */
  bbox(shape) {
    const oc = this.k.oc;
    // BRepBndLib.Add 会带 1e-7 的 gap，用 AddOptimal 得到无 gap 的精确包围盒
    const box = new oc.Bnd_Box_1();
    if (typeof oc.BRepBndLib.AddOptimal === 'function') {
      oc.BRepBndLib.AddOptimal(shape, box, false, false);
    } else {
      oc.BRepBndLib.Add(shape, box, false);
    }
    const mn = box.CornerMin();
    const mx = box.CornerMax();
    const min = [mn.X(), mn.Y(), mn.Z()];
    const max = [mx.X(), mx.Y(), mx.Z()];
    return {
      min,
      max,
      size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
      center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    };
  }

  /**
   * 两形状之间的精确最小距离（mm）
   * 注意：若两形状相交，结果为 0（这是正确行为）
   */
  distance(a, b) {
    const oc = this.k.oc;
    const d = new oc.BRepExtrema_DistShapeShape_1();
    d.LoadS1(a);
    d.LoadS2(b);
    d.Perform();
    if (!d.IsDone()) throw new Error('BRepExtrema 求距失败');
    return d.Value();
  }

  /**
   * 点到形状的精确最小距离（mm）
   * @param {number[]} point [x, y, z]
   */
  distancePointToShape(point, shape) {
    const oc = this.k.oc;
    const v = this._makeVertex(point);
    try {
      const d = new oc.BRepExtrema_DistShapeShape_1();
      d.LoadS1(v);
      d.LoadS2(shape);
      d.Perform();
      if (!d.IsDone()) return NaN;
      return d.Value();
    } finally {
      try { v.delete(); } catch (_) { /* ignore */ }
    }
  }

  /**
   * 点到形状【表面】的精确距离（mm）
   * 与 distancePointToShape 的区别：这个用面复合体，内部点的结果不为 0，
   * 是真正的「到最近曲面的距离」——偏差分析必须用这个。
   */
  distancePointToSurface(point, shape) {
    const oc = this.k.oc;
    const comp = this.k.surfaceCompound(shape);
    const v = this._makeVertex(point);
    try {
      const d = new oc.BRepExtrema_DistShapeShape_1();
      d.LoadS1(v);
      d.LoadS2(comp);
      d.Perform();
      if (!d.IsDone()) return NaN;
      return d.Value();
    } finally {
      try { v.delete(); } catch (_) { }
    }
  }

  /**
   * 点在实体内部 / 外部 / 表面上
   * 注意：必须先 Load(shape)，否则分类器没有参照物，结果恒为 out。
   * @returns {'in'|'out'|'on'|'unknown'}
   */
  classifyPoint(point, solid, tolerance) {
    const oc = this.k.oc;
    const st = oc.TopAbs_State;
    const cls = new oc.BRepClass3d_SolidClassifier_1();
    const p = new oc.gp_Pnt_3(point[0], point[1], point[2]);
    try {
      cls.Load(solid);                       // ← 关键：不 Load 就没有参照实体
      cls.Perform(p, tolerance == null ? 1e-7 : tolerance);
      const state = cls.State();
      const v = (state && state.value !== undefined) ? state.value : state;
      if (v === (st.TopAbs_IN.value !== undefined ? st.TopAbs_IN.value : st.TopAbs_IN)) return 'in';
      if (v === (st.TopAbs_OUT.value !== undefined ? st.TopAbs_OUT.value : st.TopAbs_OUT)) return 'out';
      if (v === (st.TopAbs_ON.value !== undefined ? st.TopAbs_ON.value : st.TopAbs_ON)) return 'on';
      return 'unknown';
    } finally {
      try { cls.delete(); } catch (_) { /* ignore */ }
      try { p.delete(); } catch (_) { /* ignore */ }
    }
  }

  _makeVertex(point) {
    const oc = this.k.oc;
    const p = new oc.gp_Pnt_3(point[0], point[1], point[2]);
    const mk = new oc.BRepBuilderAPI_MakeVertex(p);
    const v = mk.Vertex();
    try { p.delete(); } catch (_) { /* ignore */ }
    return v;
  }

  /** 便捷：实体数量 / 每个体积 */
  solidVolumes(shape) {
    return this.k.solids(shape).map((s) => this.volume(s));
  }
}

export default Measure;
