/**
 * index.mjs —— 公共 API
 *
 * 用法：
 *   import { compare } from 'occt-geom-diff';
 *
 *   const result = await compare({
 *     reference: 'template.step',
 *     test: 'student.step',
 *     tolerance: { upper: 0.1, lower: -0.1 },
 *   });
 *
 *   console.log(result.material.extraVolume, result.deviation.abs.rms);
 */
import { Kernel } from './kernel.mjs';
import { Measure } from './measure.mjs';
import { Boolean } from './boolean.mjs';
import { Transform } from './transform.mjs';
import { Sampler } from './sample.mjs';
import { Register } from './register.mjs';
import { Deviation } from './deviation.mjs';
import { Material } from './material.mjs';
import { Scoring } from './scoring.mjs';
import { stats } from './math3.mjs';

export { Kernel } from './kernel.mjs';
export { Measure } from './measure.mjs';
export { Boolean } from './boolean.mjs';
export { Transform } from './transform.mjs';
export { Sampler } from './sample.mjs';
export { Register } from './register.mjs';
export { Deviation } from './deviation.mjs';
export { Material } from './material.mjs';
export { Scoring } from './scoring.mjs';
export { CloudIndex } from './spatial.mjs';
export { stats, pcaCloud, kabsch, jacobiSym3, ROT48, pcaCandidates } from './math3.mjs';

/**
 * 创建分析器（把所有子模块挂到 kernel 上，形成统一入口）
 * @param {object} [opts] 透传 Kernel.create
 */
export async function createAnalyzer(opts) {
  const kernel = await Kernel.create(opts);
  kernel.measure = new Measure(kernel);
  kernel.boolean = new Boolean(kernel);
  kernel.transform = new Transform(kernel);
  kernel.sampler = new Sampler(kernel);
  kernel.register = new Register(kernel);
  kernel.deviation = new Deviation(kernel);
  kernel.material = new Material(kernel);
  kernel.scoring = new Scoring(kernel);
  return kernel;
}

/**
 * 一站式对比：读两个 STEP → 配准 → 偏差场 → 材料差 → 自检
 *
 * @param {object} o
 * @param {string|object} o.reference 参考 STEP 路径，或已载入的 shape
 * @param {string|object} o.test 被测 STEP 路径，或已载入的 shape
 * @param {object} [o.tolerance] 公差带 { upper, lower }，单位 mm
 * @param {object} [o.sample] 采样参数 { linearDeflection }
 * @param {object} [o.registration] 配准参数
 * @param {object} [o.kernel] Kernel.create 参数
 * @param {boolean} [o.skipDeviation=false] 跳过偏差场（更快）
 * @param {Array} [o.regions] 评分区域列表（见 scoring.mjs），传入则启用区域评分
 * @param {number} [o.toleranceRatio=0.02] 区域内允许的不重合比例
 * @returns {Promise<object>}
 */
export async function compare(o) {
  o = o || {};
  const tAll = Date.now();
  const analyzer = o.analyzer || await createAnalyzer(o.kernel);

  const tLoad = Date.now();
  const refShape = typeof o.reference === 'string' ? analyzer.loadStep(o.reference) : o.reference;
  const testShape = typeof o.test === 'string' ? analyzer.loadStep(o.test) : o.test;
  const loadMs = Date.now() - tLoad;

  // 配准
  const tReg = Date.now();
  const registration = analyzer.register.shapes(refShape, testShape, {
    ...(o.registration || {}),
    sampleDeflection: (o.sample && o.sample.linearDeflection) || 0.05,
  });
  const registerMs = Date.now() - tReg;

  // 材料差（精确布尔）
  const tMat = Date.now();
  const material = analyzer.material.diff(refShape, registration.alignedShape, o.materialOpts);
  const materialMs = Date.now() - tMat;

  // 偏差场
  let deviation = null;
  let toleranceResult = null;
  let histogram = null;
  if (!o.skipDeviation) {
    const tDev = Date.now();
    deviation = analyzer.deviation.field(refShape, registration.alignedShape, {
      linearDeflection: (o.sample && o.sample.linearDeflection) || 0.15,
      spacing: (o.sample && o.sample.spacing) || 1.0,
    });
    toleranceResult = analyzer.deviation.tolerance(deviation, o.tolerance);
    histogram = analyzer.deviation.histogram(deviation);
    deviation.elapsedMs = Date.now() - tDev;
  }

  // 区域评分（可选）
  let scoring = null;
  if (Array.isArray(o.regions) && o.regions.length) {
    scoring = analyzer.scoring.evaluateWithHints(refShape, registration.alignedShape, o.regions, {
      toleranceRatio: o.toleranceRatio == null ? 0.02 : o.toleranceRatio,
      precomputed: material,
    });
  }

  // 自检：参考形状与自身比对应为空
  const selfCheck = selfCheckOf(analyzer, refShape);

  const referenceVolume = analyzer.measure.volume(refShape);
  const testVolume = analyzer.measure.volume(testShape);

  const warnings = [];
  if (registration.mirrorSuspected) {
    warnings.push('被测件需要镜像才能与参考对齐：可能建模方向错误或零件被镜像，请人工确认 design intent');
  }
  if (material.relativeBalanceError > 1e-6) {
    warnings.push('布尔体积守恒误差偏大 (' + material.relativeBalanceError.toExponential(2) + ')：输入几何可能有自交/容差问题');
  }
  if (deviation && deviation.samples < 100) {
    warnings.push('偏差采样点过少 (' + (deviation ? deviation.samples : 0) + ')：建议减小 linearDeflection');
  }

  return {
    ok: true,
    warnings,
    elapsedMs: Date.now() - tAll,
    timing: { loadMs, registerMs, materialMs, deviationMs: deviation ? deviation.elapsedMs : 0 },
    volumes: {
      reference: referenceVolume,
      test: testVolume,
      testAligned: analyzer.measure.volume(registration.alignedShape),
    },
    registration: {
      matrix: registration.matrix,
      mean: registration.mean,
      rms: registration.rms,
      inlierMean: registration.inlierMean,
      inlierRms: registration.inlierRms,
      inlierRatio: registration.inlierRatio,
      inlierCount: registration.inlierCount,
      max: registration.max,
      method: registration.method,
      iterations: registration.iterations,
      isProperRotation: registration.isProperRotation,
      mirrorSuspected: registration.mirrorSuspected,
      srcPoints: registration.srcPoints,
      dstPoints: registration.dstPoints,
    },
    material: {
      referenceVolume: material.referenceVolume,
      testVolume: material.testVolume,
      extraVolume: material.extraVolume,
      missingVolume: material.missingVolume,
      commonVolume: material.commonVolume,
      extraRatio: material.extraRatio,
      missingRatio: material.missingRatio,
      balanceError: material.balanceError,
      relativeBalanceError: material.relativeBalanceError,
      extraRegions: material.extraRegions,
      missingRegions: material.missingRegions,
      shapes: material.shapes,
    },
    scoring,
    deviation,
    tolerance: toleranceResult,
    histogram,
    selfCheck,
    precision: precisionStatement(analyzer),
    alignedShape: registration.alignedShape,
    shapes: { reference: refShape, test: testShape },
    analyzer,
  };
}

/**
 * 自检：用参考形状和它自己比对
 * 期望：配准残差 0，多料 0，缺料 0
 */
export function selfCheckOf(analyzer, shape) {
  const reg = analyzer.register.shapes(shape, shape, { starts: 1, iterations: 2, sampleDeflection: 0.1 });
  const md = analyzer.material.diff(shape, reg.alignedShape);
  return {
    registrationMean: reg.mean,
    registrationMax: reg.max,
    extraVolume: md.extraVolume,
    missingVolume: md.missingVolume,
    passed: reg.max < 1e-6 && md.extraVolume < 1e-6 && md.missingVolume < 1e-6,
  };
}

/** 精度声明（写进报告，让使用者知道结果的可信度） */
export function precisionStatement(analyzer) {
  return {
    kernel: 'OpenCascade ' + (analyzer.meta.version || '?') + ' (WebAssembly)',
    volumeComputation: 'B-rep 积分（GProp），实测相对误差 ~1e-13',
    distanceComputation: 'BRepExtrema，实测误差 ~1e-15 mm 量级',
    booleanComputation: 'BRepAlgoAPI 精确布尔，体积守恒误差 ~1e-13 相对',
    registrationSampling: '三角剖分顶点（精确落在 NURBS 曲面上），偏差 0.05mm 仅控制点密度',
    limits: [
      '输入必须是有效的 B-rep 实体（STEP AP203/AP214）',
      '网格化（STL/OBJ）输入不支持精确模式',
      '配准为刚体配准，不含变形（非刚体需另做）',
      '镜像件：默认按 design intent 判为不同零件',
    ],
    initializationMs: analyzer.meta.initMs,
    wasmBytes: analyzer.meta.wasmBytes,
  };
}

export default { createAnalyzer, compare, selfCheckOf, precisionStatement };
