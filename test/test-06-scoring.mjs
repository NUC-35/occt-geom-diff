/**
 * 区域评分测试
 *
 * 判据：区域内是否「重合」
 *   - 完全相同的零件 → 每个区域都 PASS
 *   - 某区域被挖掉一块 → 该区域 FAIL，其他区域仍 PASS
 *   - 某区域多长一块 → 该区域 FAIL，且报多料
 *   - 空腔区域（该是孔）被填实 → FAIL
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
  if (!A) {
    A = await createAnalyzer({ vendor: path.join(ROOT, 'vendor') });
    A.scoring = new (await import('../src/scoring.mjs')).Scoring(A);
  }
  return A;
}

/** 基准零件：40×20×10 方块，右侧挖 Ø6 通孔 */
function makeBase(k) {
  const oc = k.oc;
  const body = new oc.BRepPrimAPI_MakeBox_1(40, 20, 10).Shape();
  const hole = k.transform.applyToShape(
    new oc.BRepPrimAPI_MakeCylinder_1(3, 30).Shape(),
    k.transform.translation(30, 10, -5)
  );
  return k.boolean.cut(body, hole);
}

/** 三个评分区域：左半、右半、孔位空腔 */
function threeRegions() {
  return [
    {
      id: 'left', name: '左侧实体区', type: 'box', kind: 'solid',
      min: [-0.5, -0.5, -0.5], max: [18, 20.5, 20],
      points: 40, requirement: '左侧实体形状应与标准一致',
    },
    {
      id: 'right', name: '右侧实体区', type: 'box', kind: 'solid',
      min: [18, -0.5, -0.5], max: [40.5, 20.5, 20],
      points: 40, requirement: '右侧实体形状应与标准一致',
    },
    {
      id: 'hole', name: 'Ø6 通孔', type: 'box', kind: 'void',
      min: [25, 5, -1], max: [35, 15, 20],
      points: 20, requirement: '此处必须是空的（Ø6 通孔）',
    },
  ];
}

export default [
  describe('区域评分：完全相同', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('所有区域 PASS，满分', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const res = k.scoring.evaluate(base, base, threeRegions(), { toleranceRatio: 0.02 });
      assert.eq(res.summary.passedCount, 3, '通过区域数');
      assert.eq(res.summary.failedCount, 0, '失败区域数');
      assert.near(res.scoreRatio, 1, 1e-9, '得分率');
      assert.eq(res.earnedPoints, 100, '得分');
    });

    t.test('每个区域的不重合比例都接近 0', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const res = k.scoring.evaluate(base, base, threeRegions(), { toleranceRatio: 0.02 });
      for (const r of res.regions) {
        assert.lt(r.mismatchRatio, 1e-9, r.id + ' 不重合比例');
      }
    });
  }),

  describe('区域评分：局部错误', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('左侧挖掉一块 → 左区 FAIL，其余 PASS', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const notch = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(6, 6, 6).Shape(),
        k.transform.translation(5, 7, 7)   // 从顶面挖 6×6×3 缺口
      );
      const broken = k.boolean.cut(base, notch);
      const res = k.scoring.evaluate(base, broken, threeRegions(), { toleranceRatio: 0.02 });

      const left = res.regions.find((r) => r.id === 'left');
      const right = res.regions.find((r) => r.id === 'right');
      const hole = res.regions.find((r) => r.id === 'hole');
      assert.ok(!left.pass, '左区应 FAIL');
      assert.gt(left.missingVolume, 50, '左区应有缺料');
      assert.ok(right.pass, '右区应 PASS');
      assert.ok(hole.pass, '孔区应 PASS');
      assert.eq(left.earnedPoints, 0, '左区得分');
      assert.eq(res.earnedPoints, 60, '总分（右40+孔20）');
    });

    t.test('左侧多长一块 → 左区 FAIL，且报多料', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const boss = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(8, 8, 5).Shape(),
        k.transform.translation(3, 6, 10)
      );
      const grown = k.boolean.fuse(base, boss);
      const res = k.scoring.evaluate(base, grown, threeRegions(), { toleranceRatio: 0.02 });
      const left = res.regions.find((r) => r.id === 'left');
      assert.ok(!left.pass, '左区应 FAIL');
      assert.gt(left.extraVolume, 50, '左区应有多料');
      assert.lt(left.missingVolume, 1e-6, '左区不应有缺料');
    });

    t.test('孔位被填实 → 孔区 FAIL（空腔语义）', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      // 把孔填上：用一根小圆柱补上
      const plug = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeCylinder_1(3, 30).Shape(),
        k.transform.translation(30, 10, -5)
      );
      const plugged = k.boolean.fuse(base, plug);
      const res = k.scoring.evaluate(base, plugged, threeRegions(), { toleranceRatio: 0.02 });
      const hole = res.regions.find((r) => r.id === 'hole');
      assert.ok(!hole.pass, '孔区应 FAIL');
      assert.gt(hole.extraVolume, 100, '孔区应报多料');
      assert.eq(hole.earnedPoints, 0, '孔区不得分');
    });

    t.test('一个区域错，不影响其他区域判定', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const notch = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(10, 10, 12).Shape(),
        k.transform.translation(20, 5, 4)   // 右区挖大缺口（避开孔位）
      );
      const broken = k.boolean.cut(base, notch);
      const res = k.scoring.evaluate(base, broken, threeRegions(), { toleranceRatio: 0.005 });
      const left = res.regions.find((r) => r.id === 'left');
      const right = res.regions.find((r) => r.id === 'right');
      assert.ok(left.pass, '左区应 PASS');
      assert.ok(!right.pass, '右区应 FAIL');
    });
  }),

  describe('区域评分：容差', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('极小误差在容差内 → PASS', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      // 在角上切掉 0.5×0.5×0.5 = 0.125mm³，对 40×20×10 的区域微不足道
      const tiny = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(0.5, 0.5, 0.5).Shape(),
        k.transform.translation(-0.2, -0.2, -0.2)
      );
      const clipped = k.boolean.cut(base, tiny);
      const res = k.scoring.evaluate(base, clipped, threeRegions(), { toleranceRatio: 0.02 });
      assert.near(res.scoreRatio, 1, 1e-9, '应满分');
    });

    t.test('容差越严，通过区域越少', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const notch = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(6, 6, 6).Shape(),
        k.transform.translation(5, 7, 7)
      );
      const broken = k.boolean.cut(base, notch);
      const strict = k.scoring.evaluate(base, broken, threeRegions(), { toleranceRatio: 0.001 });
      const loose = k.scoring.evaluate(base, broken, threeRegions(), { toleranceRatio: 0.5 });
      assert.gte(loose.earnedPoints, strict.earnedPoints, '宽容差得分应不低于严容差');
      assert.eq(loose.earnedPoints, 100, '足够宽时应满分');
    });

    t.test('不重合比例随误差单调增加', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const mk = (size) => {
        const notch = k.transform.applyToShape(
          new k.oc.BRepPrimAPI_MakeBox_1(size, size, 6).Shape(),
          k.transform.translation(5, 7, 7)
        );
        return k.boolean.cut(base, notch);
      };
      const r1 = k.scoring.evaluate(base, mk(2), threeRegions(), { toleranceRatio: 0.02 }).regions.find((r) => r.id === 'left');
      const r2 = k.scoring.evaluate(base, mk(6), threeRegions(), { toleranceRatio: 0.02 }).regions.find((r) => r.id === 'left');
      assert.gt(r2.mismatchRatio, r1.mismatchRatio, '更大缺口应给更大不重合比例');
    });
  }),

  describe('区域自动生成', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('按实体生成区域', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const regions = k.scoring.autoRegionsFromSolids(base);
      assert.eq(regions.length, 1, '单实体应生成 1 个区域');
      assert.eq(regions[0].type, 'box', '区域类型');
      assert.gt(regions[0].referenceVolume, 0, '参考体积');
    });

    t.test('网格切分区域', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const regions = k.scoring.gridRegions(base, [2, 2, 2]);
      assert.eq(regions.length, 8, '2×2×2 应生成 8 个区域');
      // 每个区域都应有体积
      for (const r of regions) {
        assert.gt(r.max[0] - r.min[0], 0, '区域 x 尺寸');
      }
    });

    t.test('网格区域评分：完全相同时全 PASS', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const regions = k.scoring.gridRegions(base, [2, 2, 2]);
      const res = k.scoring.evaluate(base, base, regions, { toleranceRatio: 0.02 });
      assert.eq(res.summary.passedCount, 8, '全部通过');
    });
  }),

  describe('得分点提示（前端用）', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('hints 包含位置、说明、得分', async () => {
      const k = await analyzer();
      const base = makeBase(k);
      const notch = k.transform.applyToShape(
        new k.oc.BRepPrimAPI_MakeBox_1(6, 6, 6).Shape(),
        k.transform.translation(5, 7, 7)
      );
      const broken = k.boolean.cut(base, notch);
      const res = k.scoring.evaluateWithHints(base, broken, threeRegions(), { toleranceRatio: 0.02 });
      assert.eq(res.hints.length, 3, '提示数量');
      for (const h of res.hints) {
        assert.ok(Array.isArray(h.center) && h.center.length === 3, h.id + ' 有中心坐标');
        assert.eq(typeof h.pass, 'boolean', h.id + ' 有通过标志');
        assert.gt(h.text.length, 0, h.id + ' 有文字说明');
      }
      const failed = res.hints.find((h) => !h.pass);
      assert.ok(failed, '应有失败提示');
      assert.gt(failed.text.indexOf('缺料') >= 0 || failed.text.indexOf('多料') >= 0, 0, '失败提示应说明多料/缺料');
    });
  }),
];
