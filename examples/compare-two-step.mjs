/**
 * 示例：比对两个 STEP 文件并打印工程报告
 *
 * 用法：
 *   node examples/compare-two-step.mjs <参考.step> <被测.step> [正公差] [负公差]
 *
 * 例：
 *   node examples/compare-two-step.mjs template.step measured.step 0.1 0.1
 *
 * 若未提供文件，会用 OCCT 生成两个示例零件（一个带凸台 = 多料，一个带盲孔 = 缺料）自我演示。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnalyzer, compare } from '../src/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function hr(title) {
  const line = '─'.repeat(66);
  console.log('\n' + line);
  console.log(title);
  console.log(line);
}

function fmt(v, digits, unit) {
  return (typeof v === 'number' ? v.toFixed(digits == null ? 3 : digits) : String(v)) + (unit || '');
}

async function main() {
  const [refArg, testArg, upperArg, lowerArg] = process.argv.slice(2);
  const upper = upperArg ? Number(upperArg) : 0.1;
  const lower = lowerArg ? -Number(lowerArg) : -0.1;

  console.log('occt-geom-diff 示例');
  console.log('初始化 OpenCascade...');
  const analyzer = await createAnalyzer({ vendor: path.join(ROOT, 'vendor') });
  console.log('  ✓ 就绪  ' + analyzer.meta.version +
    '  初始化 ' + analyzer.meta.initMs + 'ms  内存中 WASM ' +
    (analyzer.meta.wasmBytes / 1048576).toFixed(1) + 'MB');

  let reference, test, refName, testName;

  if (refArg && testArg) {
    refName = path.basename(refArg);
    testName = path.basename(testArg);
    console.log('\n读入参考件 ' + refName);
    reference = analyzer.loadStep(refArg);
    console.log('读入被测件 ' + testName);
    test = analyzer.loadStep(testArg);
  } else {
    console.log('\n（未提供 STEP 文件，生成演示零件）');
    refName = '生成: 40×20×10 方块 + Ø6 通孔';
    testName = '生成: 同上 + 凸台(多料) + 盲孔(缺料)';
    reference = demoReference(analyzer);
    test = demoTest(analyzer);
  }

  hr('零件概况');
  for (const [name, shape] of [[refName, reference], [testName, test]]) {
    const v = analyzer.measure.volume(shape);
    const a = analyzer.measure.area(shape);
    const bb = analyzer.measure.bbox(shape);
    const topo = analyzer.describe(shape);
    console.log('  ' + name);
    console.log('    体积   ' + fmt(v / 1000, 6, ' cm³') +
      '    表面积 ' + fmt(a / 100, 4, ' cm²'));
    console.log('    包围盒 ' + bb.size.map((x) => x.toFixed(3)).join(' × ') + ' mm');
    console.log('    拓扑   实体 ' + topo.solids + ' / 面 ' + topo.faces +
      ' / 边 ' + topo.edges + ' / 顶点 ' + topo.vertices);
  }

  hr('对比分析');
  const t0 = Date.now();
  const res = await compare({
    analyzer,
    reference,
    test,
    tolerance: { upper, lower },
    sample: { linearDeflection: 0.1 },
  });

  console.log('  耗时  总 ' + res.elapsedMs + 'ms' +
    '  （读入 ' + res.timing.loadMs + ' / 配准 ' + res.timing.registerMs +
    ' / 材料 ' + res.timing.materialMs + ' / 偏差 ' + res.timing.deviationMs + '）');

  hr('1) 配准');
  const r = res.registration;
  console.log('  方法      ' + r.method);
  console.log('  平均残差  ' + fmt(r.mean, 6, ' mm'));
  console.log('  RMS       ' + fmt(r.rms, 6, ' mm'));
  console.log('  最大残差  ' + fmt(r.max, 6, ' mm'));
  console.log('  内点 RMS  ' + fmt(r.inlierRms, 6, ' mm') +
    '   （内点比例 ' + fmt(r.inlierRatio * 100, 0, '%') + '，反映配准本身精度）');
  console.log('  说明      原始残差含真实几何差异（多料/缺料），内点 RMS 才是配准精度');
  console.log('  纯旋转    ' + (r.isProperRotation ? '是' : '否 ← 需要镜像！'));
  if (r.mirrorSuspected) console.log('  ⚠ 被测件需要镜像才能对齐，设计意图可能不符');

  hr('2) 材料体积差（B-rep 精确布尔）');
  const m = res.material;
  console.log('  参考体积  ' + fmt(m.referenceVolume / 1000, 6, ' cm³'));
  console.log('  被测体积  ' + fmt(res.volumes.testAligned / 1000, 6, ' cm³'));
  console.log('  重合体积  ' + fmt(m.commonVolume / 1000, 6, ' cm³'));
  console.log('  多出材料  ' + fmt(m.extraVolume / 1000, 6, ' cm³') +
    '  (' + fmt(m.extraRatio * 100, 2, '%') + ' of 参考)');
  console.log('  缺少材料  ' + fmt(m.missingVolume / 1000, 6, ' cm³') +
    '  (' + fmt(m.missingRatio * 100, 2, '%') + ' of 参考)');
  console.log('  守恒误差  ' + m.relativeBalanceError.toExponential(2) + '（应接近 0）');

  if (m.extraRegions.length) {
    console.log('\n  多料区域（前 5 个）:');
    m.extraRegions.slice(0, 5).forEach((reg, i) => {
      console.log('    ' + (i + 1) + '. 中心 (' +
        reg.center.map((x) => x.toFixed(2)).join(', ') + ')  尺寸 ' +
        reg.bbox.size.map((x) => x.toFixed(2)).join(' × '));
    });
  }
  if (m.missingRegions.length) {
    console.log('\n  缺料区域（前 5 个）:');
    m.missingRegions.slice(0, 5).forEach((reg, i) => {
      console.log('    ' + (i + 1) + '. 中心 (' +
        reg.center.map((x) => x.toFixed(2)).join(', ') + ')  尺寸 ' +
        reg.bbox.size.map((x) => x.toFixed(2)).join(' × '));
    });
  }

  hr('3) 偏差场统计（有符号，+多料 / −缺料）');
  const d = res.deviation;
  console.log('  采样点数  ' + d.samples + (d.sampleStep > 1 ? '（原始 ' + d.sampledFrom + '）' : ''));
  console.log('  平均偏差  ' + fmt(d.signedAbs.mean, 6, ' mm'));
  console.log('  RMS       ' + fmt(d.signedAbs.rms, 6, ' mm'));
  console.log('  最大偏差  ' + fmt(d.signedAbs.max, 6, ' mm'));
  console.log('  标准差    ' + fmt(d.signedAbs.std, 6, ' mm'));
  console.log('  P95       ' + fmt(d.signedAbs.p95, 6, ' mm'));
  console.log('  多料点数  ' + d.extraCount + '   缺料点数 ' + d.missingCount + '   在面上 ' + d.onCount);

  if (res.histogram) {
    const h = res.histogram;
    const peak = Math.max(1, ...h.counts);
    console.log('\n  偏差分布（±' + h.range.toFixed(2) + ' mm，' + h.bins + ' 档）:');
    const w = 40;
    h.counts.forEach((c, i) => {
      const lo = h.edges[i], hi = h.edges[i + 1];
      const bar = '█'.repeat(Math.round((c / peak) * w));
      console.log('    ' + lo.toFixed(3).padStart(7) + ' ~ ' + hi.toFixed(3).padStart(6) +
        '  ' + bar + (c ? ' ' + c : ''));
    });
  }

  hr('4) 公差判定（' + upper + ' / ' + lower + ' mm）');
  const tol = res.tolerance;
  console.log('  判定      ' + (tol.verdict === 'PASS' ? 'PASS ✓' : 'FAIL ✗'));
  console.log('  合格点数  ' + tol.withinCount + ' / ' + tol.total +
    '  (' + fmt(tol.withinRatio * 100, 2, '%') + ')');
  console.log('  超上限    ' + tol.overCount + ' 处');
  console.log('  超下限    ' + tol.underCount + ' 处');
  if (tol.overPoints.length) {
    console.log('\n  超上限位置（前 5 个）:');
    tol.overPoints.slice(0, 5).forEach((o) => {
      console.log('    (' + o.point.map((x) => x.toFixed(2)).join(', ') + ')  +' +
        o.deviation.toFixed(3) + ' mm');
    });
  }

  hr('5) 自检（参考件与自身比对，必须全 0）');
  const sc = res.selfCheck;
  console.log('  配准残差  ' + fmt(sc.registrationMean, 9, ' mm'));
  console.log('  多料体积  ' + fmt(sc.extraVolume, 9, ' mm³'));
  console.log('  缺料体积  ' + fmt(sc.missingVolume, 9, ' mm³'));
  console.log('  结果      ' + (sc.passed ? 'PASS ✓ 管线可信' : 'FAIL ✗ 管线有问题！'));

  if (res.warnings.length) {
    hr('警告');
    res.warnings.forEach((w) => console.log('  ⚠ ' + w));
  }

  hr('精度声明');
  const p = res.precision;
  console.log('  内核        ' + p.kernel);
  console.log('  体积计算    ' + p.volumeComputation);
  console.log('  距离计算    ' + p.distanceComputation);
  console.log('  布尔运算    ' + p.booleanComputation);
  console.log('  配准采样    ' + p.registrationSampling);
  console.log('  限制        ' + p.limits.join('\n              '));

  console.log('\n完成，总耗时 ' + (Date.now() - t0) + 'ms\n');
}

/* ---------- 演示零件 ---------- */
function demoReference(k) {
  const oc = k.oc;
  const body = new oc.BRepPrimAPI_MakeBox_1(40, 20, 10).Shape();
  const hole = k.transform.applyToShape(
    new oc.BRepPrimAPI_MakeCylinder_1(3, 30).Shape(),
    k.transform.translation(20, 10, -5)
  );
  return k.boolean.cut(body, hole);
}

function demoTest(k) {
  const oc = k.oc;
  let s = demoReference(k);
  // 多料：右上方加一个 10×10×4 凸台
  const boss = k.transform.applyToShape(
    new oc.BRepPrimAPI_MakeBox_1(10, 10, 4).Shape(),
    k.transform.translation(2, 5, 10)
  );
  s = k.boolean.fuse(s, boss);
  // 缺料：底部挖一个 6×6×2 盲槽
  const pocket = k.transform.applyToShape(
    new oc.BRepPrimAPI_MakeBox_1(6, 6, 4).Shape(),
    k.transform.translation(30, 7, -2)
  );
  s = k.boolean.cut(s, pocket);
  // 模拟装夹误差：整体平移 + 旋转
  return k.transform.applyToShape(s,
    k.transform.multiply(
      k.transform.translation(15, -8, 6),
      k.transform.rotation([0.2, 1, 0.1], 23)
    ));
}

main().catch((e) => {
  console.error('\n失败: ' + e.message);
  console.error((e.stack || '').split('\n').slice(0, 8).join('\n'));
  process.exit(1);
});
