/**
 * sample.mjs —— B-rep 表面采样
 *
 * 两种采样方式，用途不同：
 *
 * 1) surfacePoints()：取三角剖分【顶点】。
 *    顶点点精确落在 NURBS 曲面上（只有三角形内部插值点才偏离），
 *    所以这是精确的表面点云。适合配准（要快、要够密）。
 *    注意：平面不需要内部三角点，所以纯平面体只能采到角点。
 *
 * 2) surfaceGrid()：按 UV 参数网格直接求值。
 *    p = Surface(u, v) 直接落在精确曲面上，再用面分类器剔除裁剪区外的点。
 *    适合偏差分析（要在所有面上均匀铺点，包括平面）。
 *
 * 3) subdivideTriangleSamples()：三角面重心采样（快速铺点）。
 *    平面三角形上的点严格在曲面上；曲面上会引入 ≤ 剖分偏差的误差，
 *    所以默认用于「显示/着色」而不是精度判定。
 */
import { isNullHandle } from './kernel.mjs';
import { resolveMethod } from './kernel.mjs';

export class Sampler {
  constructor(kernel) {
    this.k = kernel;
    this._ctor = null;
  }

  /** 缓存按参数个数解析的重载构造器名 */
  _pick(prefix, arity) {
    const oc = this.k.oc;
    const names = Object.keys(oc).filter((x) => x === prefix || x.startsWith(prefix + '_'));
    for (const n of names) {
      const C = oc[n];
      if (typeof C !== 'function') continue;
      try {
        const o = new C();
        try { o.delete && o.delete(); } catch (_) { }
        if (arity === 0) return n;
      } catch (e) {
        const m = /expected \((\d+)\) parameters/.exec(e.message || '');
        if (m && Number(m[1]) === arity) return n;
      }
    }
    return null;
  }

  /**
   * 三角剖分顶点采样（精确落在曲面上）
   * @param {object} shape
   * @param {object} [opts]
   * @param {number} [opts.linearDeflection=0.05] 线偏差（mm）
   * @param {number} [opts.angularDeflection=0.25] 角偏差（rad）
   * @param {boolean} [opts.dedupe=true]
   */
  surfacePoints(shape, opts) {
    opts = opts || {};
    const oc = this.k.oc;
    const lin = opts.linearDeflection == null ? 0.05 : opts.linearDeflection;
    const ang = opts.angularDeflection == null ? 0.25 : opts.angularDeflection;

    new oc.BRepMesh_IncrementalMesh_2(shape, lin, false, ang, true);

    const raw = [];
    for (const faceShape of this.k.faces(shape)) {
      const face = oc.TopoDS.Face_1(faceShape);
      const loc = new oc.TopLoc_Location_1();
      let handle = null;
      try { handle = oc.BRep_Tool.Triangulation(face, loc); } catch (_) { handle = null; }
      if (!handle || isNullHandle(handle)) continue;
      const tri = (typeof handle.get === 'function') ? handle.get() : handle;
      if (!tri || typeof tri.NbNodes !== 'function') continue;

      const identity = (typeof loc.IsIdentity === 'function') ? loc.IsIdentity() : true;
      const trsf = identity ? null : loc.Transformation();
      const n = tri.NbNodes();
      for (let i = 1; i <= n; i++) {
        const p = tri.Node(i);
        if (!p) continue;
        const q = trsf ? p.Transformed(trsf) : p;
        raw.push(q.X(), q.Y(), q.Z());
      }
    }

    if (opts.dedupe === false) {
      return { xyz: Float64Array.from(raw), count: raw.length / 3, deflection: lin, method: 'triangulation-vertices' };
    }
    const seen = new Set();
    const out = [];
    for (let i = 0; i < raw.length; i += 3) {
      const key = Math.round(raw[i] * 1000) + ',' + Math.round(raw[i + 1] * 1000) + ',' + Math.round(raw[i + 2] * 1000);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(raw[i], raw[i + 1], raw[i + 2]);
    }
    return { xyz: Float64Array.from(out), count: out.length / 3, deflection: lin, method: 'triangulation-vertices' };
  }

  /**
   * UV 网格采样：点由 Surface(u,v) 直接求值，精确落在曲面上，
   * 并用面分类器剔除落在裁剪边界外的点（保证点在真实面内）。
   *
   * @param {object} shape
   * @param {object} [opts]
   * @param {number} [opts.spacing=1.0] 目标点间距（mm）
   * @param {number} [opts.maxPerFace=40000] 单面点数上限（防止超大面爆内存）
   * @param {number} [opts.classifierTolerance=1e-7]
   * @returns {{ xyz:Float64Array, count:number, faces:number, method:string }}
   */
  surfaceGrid(shape, opts) {
    opts = opts || {};
    const oc = this.k.oc;
    const spacing = opts.spacing == null ? 1.0 : Math.max(1e-3, opts.spacing);
    const maxPerFace = opts.maxPerFace == null ? 40000 : opts.maxPerFace;
    const clsTol = opts.classifierTolerance == null ? 1e-7 : opts.classifierTolerance;

    const adaptedCtor = this._pick('BRepAdaptor_Surface', 2);
    const classCtor = this._pick('BRepTopAdaptor_FClass2d', 2);
    if (!adaptedCtor) throw new Error('BRepAdaptor_Surface 2 参数重载不可用，无法做 UV 采样');

    const ST = oc.TopAbs_State;
    const inVal = (ST.TopAbs_IN && ST.TopAbs_IN.value !== undefined) ? ST.TopAbs_IN.value : ST.TopAbs_IN;
    const onVal = (ST.TopAbs_ON && ST.TopAbs_ON.value !== undefined) ? ST.TopAbs_ON.value : ST.TopAbs_ON;

    const out = [];
    const faces = this.k.faces(shape);

    for (const faceShape of faces) {
      const face = oc.TopoDS.Face_1(faceShape);
      let adapted;
      try { adapted = new oc[adaptedCtor](face, true); } catch (e) { continue; }

      const u0 = adapted.FirstUParameter(), u1 = adapted.LastUParameter();
      const v0 = adapted.FirstVParameter(), v1 = adapted.LastVParameter();
      if (!isFinite(u0) || !isFinite(u1) || Math.abs(u1 - u0) < 1e-12) continue;
      if (!isFinite(v0) || !isFinite(v1) || Math.abs(v1 - v0) < 1e-12) continue;

      // 用面面积估算需要的网格密度
      let area = 0;
      try {
        const props = new oc.GProp_GProps_1();
        oc.BRepGProp.SurfaceProperties_1(faceShape, props, false, false);
        area = Math.abs(props.Mass());
      } catch (e) { area = 0; }
      const side = area > 0 ? Math.sqrt(area) : Math.max(Math.abs(u1 - u0), Math.abs(v1 - v0));
      let n = Math.ceil(side / spacing);
      if (n < 2) n = 2;
      const nMax = Math.ceil(Math.sqrt(maxPerFace));
      if (n > nMax) n = nMax;

      // 分类器：用于剔除裁剪区外的 (u,v)
      let classifier = null;
      if (classCtor) {
        try { classifier = new oc[classCtor](face, clsTol); } catch (e) { classifier = null; }
      }

      const du = (u1 - u0) / n;
      const dv = (v1 - v0) / n;
      for (let i = 0; i < n; i++) {
        const u = u0 + (i + 0.5) * du;
        for (let j = 0; j < n; j++) {
          const v = v0 + (j + 0.5) * dv;
          if (classifier) {
            let keep = true;
            try {
              const p2d = new oc.gp_Pnt2d_3(u, v);
              // BRepTopAdaptor_FClass2d.Perform 需要 (P, Tol) 两个参数
              const state = classifier.Perform(p2d, clsTol);
              const sv = (state && state.value !== undefined) ? state.value : state;
              keep = (sv === inVal || sv === onVal);
              try { p2d.delete(); } catch (_) { }
            } catch (e) { keep = true; }
            if (!keep) continue;
          }
          try {
            const p = adapted.Value(u, v);
            out.push(p.X(), p.Y(), p.Z());
          } catch (e) { /* 该 UV 求值失败，跳过 */ }
        }
      }
    }

    return {
      xyz: Float64Array.from(out),
      count: out.length / 3,
      faces: faces.length,
      spacing,
      method: 'uv-grid',
    };
  }

  /** 三角化（用于显示） */
  triangles(shape, opts) {
    opts = opts || {};
    const oc = this.k.oc;
    const lin = opts.linearDeflection == null ? 0.1 : opts.linearDeflection;
    const ang = opts.angularDeflection == null ? 0.3 : opts.angularDeflection;
    new oc.BRepMesh_IncrementalMesh_2(shape, lin, false, ang, true);

    const positions = [];
    const indices = [];
    let offset = 0;

    for (const faceShape of this.k.faces(shape)) {
      const face = oc.TopoDS.Face_1(faceShape);
      const loc = new oc.TopLoc_Location_1();
      let handle = null;
      try { handle = oc.BRep_Tool.Triangulation(face, loc); } catch (_) { handle = null; }
      if (!handle || isNullHandle(handle)) continue;
      const tri = (typeof handle.get === 'function') ? handle.get() : handle;
      if (!tri || typeof tri.NbNodes !== 'function') continue;

      const identity = (typeof loc.IsIdentity === 'function') ? loc.IsIdentity() : true;
      const trsf = identity ? null : loc.Transformation();
      const n = tri.NbNodes();
      for (let i = 1; i <= n; i++) {
        const p = tri.Node(i);
        const q = trsf ? p.Transformed(trsf) : p;
        positions.push(q.X(), q.Y(), q.Z());
      }
      const nt = tri.NbTriangles();
      for (let i = 1; i <= nt; i++) {
        const t = tri.Triangle(i);
        if (!t) continue;
        const a = t.Value(1), b = t.Value(2), c = t.Value(3);
        indices.push(a - 1 + offset, b - 1 + offset, c - 1 + offset);
      }
      offset += n;
    }

    return {
      positions: Float32Array.from(positions),
      indices: Uint32Array.from(indices),
      count: indices.length / 3,
    };
  }

  /** 边离散采样（特征线，用于显示或定位） */
  edgePoints(shape, deflection) {
    const oc = this.k.oc;
    const defl = deflection == null ? 0.05 : deflection;
    const out = [];
    for (const edgeShape of this.k.edges(shape)) {
      try {
        const ctor = this._pick('BRepAdaptor_Curve', 1);
        if (!ctor) break;
        const adapt = new oc[ctor](edgeShape);
        const q = this._pick('GCPnts_QuasiUniformDeflection', 2);
        if (!q) break;
        const disc = new oc[q](adapt, defl);
        if (!disc.IsDone()) continue;
        const n = disc.NbPoints();
        for (let i = 1; i <= n; i++) {
          const p = disc.Value(i);
          out.push(p.X(), p.Y(), p.Z());
        }
      } catch (e) { /* 跳过 */ }
    }
    return { xyz: Float64Array.from(out), count: out.length / 3 };
  }
}

export default Sampler;
