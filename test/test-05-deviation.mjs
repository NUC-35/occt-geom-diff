/**
 * 偏差场 / 材料差 集成测试
 *
 * 验证工程语义：
 *   有符号偏差：+ = 多料，− = 缺料
 *   公差判定：within / over / under 计数正确
 *   材料区域：能在正确位置聚出「多料区」
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, assert } from './harness.mjs';
import { createAnalyzer } from '../src/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const hasVendor = fs.existsSync(path.join(ROOT, 'vendor', 'opencascade.wasm.wasm'));

let A = null;
async function analyzer() {
  if (!A) A = await createAnalyzer({ vendor: path.join(ROOT, 'vendor') });
  return A;
}

function mkBox(k, dx, dy, dz) { return new k.oc.BRepPrimAPI_MakeBox_1(dx, dy, dz).Shape(); }
function mkCyl(k, r, h) { return new k.oc.BRepPrimAPI_MakeCylinder_1(r, h).Shape(); }

function makeBase(k) {
  // 40×20×10 的方块，带一个 Ø6 通孔
  const oc = k.oc;
  const body = new k.oc.BRepPrimAPI_MakeBox_1(40, 20, 10).Shape();
  const hole = k.transform.applyToShape(
    new k.oc.BRepPrimAPI_MakeCylinder_1(3, 40).Shape(),
    k.transform.translation(20, 10, -5)
  );
  return k.boolean.cut(body, hole);
}

export default [
  describe('有符号偏差场', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT 运行时', ''); return; }

    t.test('完全相同 → 偏差全 0', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const dev = k.deviation.field(base, base, { linearDeflection: 0.5 });
      assert.gt(dev.samples, 8, '采样点数');
      assert.lt(dev.abs.max, 1e-6, '最大偏差');
      assert.lt(dev.abs.mean, 1e-7, '平均偏差');
      assert.eq(dev.extraCount, 0, '多料点数');
      assert.eq(dev.missingCount, 0, '缺料点数');
    });

    t.test('多料 → 正偏差', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      // 在上面加一个 10×10×5 的凸台
      const boss = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(10, 10, 5).Shape(),
        k.transform.translation(2, 5, 10)
      );
      const withBoss = k.boolean.fuse(base, boss);
      const dev = k.deviation.field(base, withBoss, { linearDeflection: 0.5 });
      assert.gt(dev.extraCount, 0, '应有多料点');
      assert.gt(dev.signedAbs.max, 4, '最大正偏差应约等于凸台高度 5mm');
      assert.lt(dev.signedAbs.max, 6, '最大正偏差不应超过 6mm');
    });

    t.test('缺料 → 负偏差', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      // 从底部再挖一个 8×8×4 的槽（只从底面挖）
      const pocket = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(8, 8, 4).Shape(),
        k.transform.translation(15, 6, -2)   // -2 让槽与基体相交 2mm（原来 -4 是相切，切不掉东西）
      );
      const withPocket = k.boolean.cut(base, pocket);
      const dev = k.deviation.field(base, withPocket, { linearDeflection: 0.5 });
      assert.gt(dev.missingCount, 0, '应有缺料点');
      // 槽内表面到基准表面距离最大约 4mm，符号应为负
      const minSigned = Math.min.apply(null, dev.signed);
      assert.lt(minSigned, -1, '最小（最负）偏差应显著为负');
    });
  }),

  describe('公差判定', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('完全相同 → 全部合格 PASS', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const dev = k.deviation.field(base, base, { linearDeflection: 0.5 });
      const tol = k.deviation.tolerance(dev, { upper: 0.1, lower: -0.1 });
      assert.eq(tol.verdict, 'PASS', '判定');
      assert.eq(tol.overCount, 0, '超上限点数');
      assert.eq(tol.underCount, 0, '超下限点数');
      assert.near(tol.withinRatio, 1, 1e-9, '合格率');
    });

    t.test('凸台件 → FAIL，且超差点数与凸台面积相称', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const boss = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(10, 10, 5).Shape(),
        k.transform.translation(2, 5, 10)
      );
      const withBoss = k.boolean.fuse(base, boss);
      const dev = k.deviation.field(base, withBoss, { linearDeflection: 0.5 });
      const tol = k.deviation.tolerance(dev, { upper: 0.1, lower: -0.1 });
      assert.eq(tol.verdict, 'FAIL', '判定');
      assert.gt(tol.overCount, 0, '超上限点数');
      assert.gt(tol.withinRatio, 0.5, '大部分表面仍应合格');
      assert.lte(tol.withinRatio, 1, '合格率上限');
      assert.eq(tol.withinCount + tol.overCount + tol.underCount, tol.total, '计数守恒');
    });

    t.test('公差带越宽，合格率越高（单调性）', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const boss = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(10, 10, 5).Shape(),
        k.transform.translation(2, 5, 10)
      );
      const withBoss = k.boolean.fuse(base, boss);
      const dev = k.deviation.field(base, withBoss, { linearDeflection: 0.5 });
      const tight = k.deviation.tolerance(dev, { upper: 0.05, lower: -0.05 });
      const loose = k.deviation.tolerance(dev, { upper: 5, lower: -5 });
      assert.gte(loose.withinRatio, tight.withinRatio, '宽公差合格率应不低于紧公差');
      assert.near(loose.withinRatio, 1, 1e-9, '±5mm 应全部合格');
    });
  }),

  describe('偏差直方图', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('计数总和 = 采样点数', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const dev = k.deviation.field(base, base, { linearDeflection: 0.5 });
      const h = k.deviation.histogram(dev);
      const total = h.counts.reduce((a, b) => a + b, 0);
      assert.eq(total, dev.samples, '直方图计数总和');
      assert.eq(h.edges.length, h.bins + 1, '边界数量');
    });

    t.test('完全相同 → 全部落在中心桶', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const dev = k.deviation.field(base, base, { linearDeflection: 0.5 });
      const h = k.deviation.histogram(dev, 21, 1);
      const center = Math.floor(h.bins / 2);
      assert.eq(h.counts[center], dev.samples, '中心桶计数');
    });
  }),

  describe('材料体积差 + 空间定位', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('完全相同 → 多料/缺料均为 0', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const md = k.material.diff(base, base);
      assert.lt(md.extraVolume, 1e-9, '多料');
      assert.lt(md.missingVolume, 1e-9, '缺料');
      assert.near(md.commonVolume, k.measure.volume(base), 1e-9, '交集');
      assert.lt(md.relativeBalanceError, 1e-12, '守恒误差');
    });

    t.test('凸台件 → 多料体积精确 = 凸台体积', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const bossBox = new k.oc.BRepPrimAPI_MakeBox_1(10, 10, 5).Shape();
      const boss = k.transform.applyToShape(bossBox, k.transform.translation(2, 5, 10));
      const withBoss = k.boolean.fuse(base, boss);
      const md = k.material.diff(base, withBoss);
      // 凸台完整位于方块上方，不与 base 相交 → 多料体积 = 凸台体积 = 500
      assert.near(md.extraVolume, 500, 1e-6, '多料体积');
      assert.lt(md.missingVolume, 1e-9, '缺料体积');
      assert.near(md.extraRatio, 500 / k.measure.volume(base), 1e-9, '多料占比');
    });

    t.test('多料区域能在正确位置聚类', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const boss = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(10, 10, 5).Shape(),
        k.transform.translation(2, 5, 10)
      );
      const withBoss = k.boolean.fuse(base, boss);
      const md = k.material.diff(base, withBoss, { clusterCell: 20, minClusterPoints: 4 });
      assert.gt(md.extraRegions.length, 0, '应聚出多料区域');
      const r = md.extraRegions[0];
      // 凸台中心 (7, 10, 12.5) 附近
      assert.near(r.center[0], 7, 3, '区域中心 x');
      assert.near(r.center[1], 10, 3, '区域中心 y');
      assert.near(r.center[2], 12.5, 2, '区域中心 z');
    });

    t.test('缺料区域能在正确位置聚类', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const pocket = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(8, 8, 4).Shape(),
        k.transform.translation(15, 6, -2)   // -2 让槽与基体相交 2mm（原来 -4 是相切，切不掉东西）
      );
      const withPocket = k.boolean.cut(base, pocket);
      const md = k.material.diff(base, withPocket, { clusterCell: 20, minClusterPoints: 4 });
      assert.gt(md.missingRegions.length, 0, '应聚出缺料区域');
      const r = md.missingRegions[0];
      assert.near(r.center[0], 19, 4, '缺料区域中心 x');
      assert.near(r.center[2], 0, 3, '缺料区域中心 z');
    });

    t.test('守恒误差在容差内', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const moved = k.transform.applyToShape(base, k.transform.translation(0.37, -0.21, 0.13));
      const md = k.material.diff(base, moved);
      assert.lt(md.relativeBalanceError, 1e-6, '相对守恒误差');
    });
  }),

  describe('一站式 compare()', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('返回完整报告结构', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const boss = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(10, 10, 5).Shape(),
        k.transform.translation(2, 5, 10)
      );
      const withBoss = k.transform.applyToShape(k.boolean.fuse(base, boss), k.transform.translation(11, -3, 7));
      // 用 shape 传入，避免依赖 STEP 文件
      const { compare } = await import('../src/index.mjs');
      const res = await compare({
        analyzer: k,
        reference: base,
        test: withBoss,
        tolerance: { upper: 0.2, lower: -0.2 },
        sample: { linearDeflection: 0.5 },
        registration: { sampleDeflection: 0.3 },
      });
      assert.ok(res.ok, 'ok 标志');
      assert.ok(res.registration, '有配准结果');
      assert.ok(res.material, '有材料差');
      assert.ok(res.deviation, '有偏差场');
      assert.ok(res.tolerance, '有公差判定');
      assert.ok(res.selfCheck, '有自检');
      assert.eq(res.tolerance.verdict, 'FAIL', '有凸台应 FAIL');
      // 自检必须通过
      assert.ok(res.selfCheck.passed, '自检通过');
      assert.lt(res.selfCheck.extraVolume, 1e-6, '自检多料');
      assert.lt(res.selfCheck.missingVolume, 1e-6, '自检缺料');
      assert.ok(Array.isArray(res.warnings), 'warnings 是数组');
      assert.ok(res.precision && res.precision.kernel, '有精度声明');
    });

    t.test('完全相同 → PASS 且无警告', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const { compare } = await import('../src/index.mjs');
      const res = await compare({
        analyzer: k,
        reference: base,
        test: base,
        tolerance: { upper: 0.1, lower: -0.1 },
        sample: { linearDeflection: 0.5 },
        registration: { sampleDeflection: 0.3 },
      });
      assert.eq(res.tolerance.verdict, 'PASS', '判定');
      assert.eq(res.warnings.length, 0, '不应有警告');
      assert.lt(res.material.extraVolume, 1e-6, '多料');
    });
  }),
];
