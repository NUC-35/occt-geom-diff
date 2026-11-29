/**
 * kernel.mjs —— OpenCascade 内核管理
 *
 * 统一负责：初始化、STEP 读写、拓扑枚举。
 * 所有上层模块都通过 Kernel 实例访问 OCCT，避免全局状态散落。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_VENDOR = path.resolve(HERE, '..', 'vendor');

/** 通用工具：embind handle 空值判定 */
export function isNullHandle(x) {
  if (!x) return true;
  if (typeof x.isNull === 'function') return x.isNull();
  if (typeof x.IsNull === 'function') return x.IsNull();
  if (typeof x.isNull === 'boolean') return x.isNull;
  return false;
}

/** 安全调用成员方法 */
export function callSafe(obj, name, args, dflt) {
  try {
    if (!obj || typeof obj[name] !== 'function') return dflt;
    return obj[name](...(args || []));
  } catch (e) { return dflt; }
}

/** 带重载后缀的方法名解析（OCCT 绑定里重载方法带 _1/_2 后缀） */
export function resolveMethod(obj, base, argCount) {
  if (!obj) return null;
  const exact = base + '_' + argCount;
  if (typeof obj[exact] === 'function') return obj[exact].bind(obj);
  if (typeof obj[base] === 'function') return obj[base].bind(obj);
  return null;
}

export class Kernel {
  /**
   * @param {object} oc  已初始化的 OpenCascade 模块对象
   * @param {object} meta { version, initMs, wasmBytes, vendor }
   */
  constructor(oc, meta) {
    this.oc = oc;
    this.meta = meta;
    this._seq = 0;
    this._surfaceCache = new WeakMap();
  }

  /**
   * 把所有面组成一个 Compound，用于「点到曲面」的距离计算。
   * 注意：直接对实体求点到距离时，内部点距离恒为 0；
   *      需要「到表面的距离」时必须用面复合体。
   */
  surfaceCompound(shape) {
    if (this._surfaceCache.has(shape)) return this._surfaceCache.get(shape);
    const oc = this.oc;
    const builder = new oc.TopoDS_Builder();
    const comp = new oc.TopoDS_Compound();
    builder.MakeCompound(comp);
    for (const f of this.faces(shape)) builder.Add(comp, f);
    this._surfaceCache.set(shape, comp);
    return comp;
  }

  /**
   * 创建内核实例
   * @param {object} [opts]
   * @param {string} [opts.vendor] vendor 目录（含 opencascade.wasm.js/.wasm）
   * @param {Uint8Array} [opts.wasmBinary] 直接传 wasm 字节（跳过磁盘读取）
   * @returns {Promise<Kernel>}
   */
  static async create(opts) {
    opts = opts || {};
    const vendor = opts.vendor || DEFAULT_VENDOR;
    const gluePath = path.join(vendor, 'opencascade.wasm.js');
    const wasmPath = path.join(vendor, 'opencascade.wasm.wasm');

    if (!fs.existsSync(gluePath) || !fs.existsSync(wasmPath)) {
      throw new Error(
        'OpenCascade 运行时缺失。请先运行:\n' +
        '  node scripts/fetch-occt.mjs\n' +
        '或把 opencascade.wasm.js / opencascade.wasm.wasm 放进 ' + vendor
      );
    }

    const t0 = Date.now();
    const wasmBinary = opts.wasmBinary || new Uint8Array(fs.readFileSync(wasmPath));
    const mod = await import('file://' + gluePath.replace(/\\/g, '/'));
    const oc = await mod.default({
      wasmBinary,
      locateFile: (p) => path.join(vendor, p),
    });
    const initMs = Date.now() - t0;
    return new Kernel(oc, {
      version: oc.VERSION || 'unknown',
      initMs,
      wasmBytes: wasmBinary.length,
      vendor,
    });
  }

  /* ================= STEP ================= */

  /**
   * 从字节加载 STEP
   * 注意：Emscripten 的 MEMFS 看不到宿主路径，必须写进虚拟文件系统；
   *      并且路径要短（实测过长文件名会导致读取失败）。
   */
  loadStepFromBuffer(buf) {
    const oc = this.oc;
    const vp = '/in.step';
    try { oc.FS.unlink(vp); } catch (_) { /* 不存在即可 */ }
    oc.FS.writeFile(vp, new Uint8Array(buf));
    const reader = new oc.STEPControl_Reader_1();
    const st = reader.ReadFile(vp);
    const stv = (st && st.value !== undefined) ? st.value : st;
    try { oc.FS.unlink(vp); } catch (_) { /* ignore */ }
    if (stv !== 1) throw new Error('STEP 读取失败 (status=' + stv + ')');
    reader.TransferRoots();
    return reader.OneShape();
  }

  /** 从磁盘加载 STEP */
  loadStep(file) {
    return this.loadStepFromBuffer(fs.readFileSync(file));
  }

  /* ================= 拓扑 ================= */

  /** 枚举子形状 */
  _explore(shape, enumName) {
    const E = this.oc.TopAbs_ShapeEnum;
    const out = [];
    const e = new this.oc.TopExp_Explorer_2(shape, E[enumName], E.TopAbs_SHAPE);
    while (e.More()) {
      out.push(e.Current());
      e.Next();
    }
    return out;
  }

  solids(shape) { return this._explore(shape, 'TopAbs_SOLID'); }
  shells(shape) { return this._explore(shape, 'TopAbs_SHELL'); }
  faces(shape) { return this._explore(shape, 'TopAbs_FACE'); }
  edges(shape) { return this._explore(shape, 'TopAbs_EDGE'); }
  vertices(shape) { return this._explore(shape, 'TopAbs_VERTEX'); }

  /** TopoDS_Face 强类型转换 */
  toFace(faceShape) { return this.oc.TopoDS.Face_1(faceShape); }

  /** 给形状起个可读名字（取第一个实体的类型信息） */
  describe(shape) {
    // 注意：TopExp_Explorer 枚举顶点会按「每个面一次」重复访问，
    //       需要按坐标去重才能得到真实顶点数。
    const verts = this.vertices(shape);
    const seen = new Set();
    for (const v of verts) {
      try {
        const vtx = this.oc.TopoDS.Vertex_1 ? this.oc.TopoDS.Vertex_1(v) : v;
        const p = this.oc.BRep_Tool.Pnt(vtx);
        const k = p.X().toFixed(6) + ',' + p.Y().toFixed(6) + ',' + p.Z().toFixed(6);
        seen.add(k);
        p.delete && p.delete();
      } catch (e) { seen.add('v' + seen.size); }
    }
    return {
      solids: this.solids(shape).length,
      shells: this.shells(shape).length,
      faces: this.faces(shape).length,
      edges: this.edges(shape).length,
      vertices: seen.size,
    };
  }
}

export default Kernel;
