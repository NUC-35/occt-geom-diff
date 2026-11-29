/**
 * 内核测试：精确度量 + 布尔（需要 OCCT）
 *
 * 全部用 OCCT 生成的立方体做基准，理论值已知，可验证绝对精度。
 * 立方体 10×10×10 → 体积 1000mm³，表面积 600mm²
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, assert } from './harness.mjs';
import { createAnalyzer } from '../src/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const hasVendor = fs.existsSync(path.join(ROOT, 'vendor', 'opencascade.wasm.wasm'));

/* 延迟初始化的共享分析器 */
let A = null;
async function analyzer() {
  if (!A) A = await createAnalyzer({ vendor: path.join(ROOT, 'vendor') });
  return A;
}

function makeBox(k, dx, dy, dz) {
  const oc = k.oc;
  const mk = new oc.BRepPrimAPI_MakeBox_1(dx, dy, dz);
  return mk.Shape();
}

export default [
  describe('Kernel 内核初始化', (t) => {
    if (!hasVendor) {
      t.skip('OCCT 运行时', '缺少 vendor/，先运行 npm run fetch-occt');
      return;
    }
    t.test('初始化成功并报告元信息', async () => {
      const k = await analyzer();
      assert.ok(k.oc, '有 oc 对象');
      assert.gt(k.meta.initMs, 0, '初始化耗时');
      assert.gt(k.meta.wasmBytes, 1e7, 'wasm 体积');
      assert.ok(k.meta.version !== undefined, '版本信息存在');
    });
    t.test('子模块已挂载', async () => {
      const k = await analyzer();
      assert.ok(k.measure && k.boolean && k.transform && k.sampler, '基础模块');
      assert.ok(k.register && k.deviation && k.material, '分析模块');
    });
  }),

  describe('精确体积（B-rep 积分）', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }
    t.test('10³ 立方体体积 = 1000 精确', async () => {
      const k = await analyzer();
      const box = makeBox(k, 10, 10, 10);
      const v = k.measure.volume(box);
      assert.near(v, 1000, 1e-9, '体积');
    });
    t.test('非整数尺寸立方体', async () => {
      const k = await analyzer();
      const box = makeBox(k, 12.345, 6.789, 3.21);
      const v = k.measure.volume(box);
      const expect = 12.345 * 6.789 * 3.21;
      assert.near(v, expect, 1e-9, '体积');
    });
    t.test('10³ 立方体表面积 = 600 精确', async () => {
      const k = await analyzer();
      const box = makeBox(k, 10, 10, 10);
      assert.near(k.measure.area(box), 600, 1e-9, '表面积');
    });
    t.test('质心 = 几何中心', async () => {
      const k = await analyzer();
      const box = makeBox(k, 10, 20, 30);
      const c = k.measure.centroid(box);
      assert.near(c[0], 5, 1e-9, 'cx');
      assert.near(c[1], 10, 1e-9, 'cy');
      assert.near(c[2], 15, 1e-9, 'cz');
    });
    t.test('包围盒精确', async () => {
      const k = await analyzer();
      const box = makeBox(k, 10, 20, 30);
      const bb = k.measure.bbox(box);
      assert.near(bb.size[0], 10, 1e-9, 'dx');
      assert.near(bb.size[1], 20, 1e-9, 'dy');
      assert.near(bb.size[2], 30, 1e-9, 'dz');
      assert.near(bb.min[0], 0, 1e-9, 'minx');
      assert.near(bb.max[2], 30, 1e-9, 'maxz');
    });
    t.test('拓扑计数', async () => {
      const k = await analyzer();
      const box = makeBox(k, 10, 10, 10);
      const d = k.describe(box);
      assert.eq(d.faces, 6, '面数');
      assert.eq(d.solids, 1, '实体数');
      assert.eq(d.vertices, 8, '顶点数');
    });
  }),

  describe('精确最小距离（BRepExtrema）', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }
    t.test('分开 3.7mm 的两立方体', async () => {
      const k = await analyzer();
      const a = makeBox(k, 10, 10, 10);
      const b = makeBox(k, 10, 10, 10);
      const bm = k.transform.applyToShape(b, k.transform.translation(13.7, 0, 0));
      assert.near(k.measure.distance(a, bm), 3.7, 1e-9, '距离');
    });
    t.test('自身距离 = 0', async () => {
      const k = await analyzer();
      const a = makeBox(k, 10, 10, 10);
      assert.near(k.measure.distance(a, a), 0, 1e-12, '自身距离');
    });
    t.test('点到实体 / 点到曲面 的区别（工程要点）', async () => {
      const k = await analyzer();
      const a = makeBox(k, 10, 10, 10);
      // 外部点到实体的距离 = 到表面的距离 = 5
      assert.near(k.measure.distancePointToShape([15, 5, 5], a), 5, 1e-9, '外部点→实体');
      assert.near(k.measure.distancePointToSurface([15, 5, 5], a), 5, 1e-9, '外部点→曲面');
      // 内部点到【实体】距离恒为 0（实体包含该点）
      assert.near(k.measure.distancePointToShape([5, 5, 5], a), 0, 1e-12, '内部点→实体');
      // 内部点到【曲面】距离 = 5（这才是偏差分析要的）
      assert.near(k.measure.distancePointToSurface([5, 5, 5], a), 5, 1e-9, '内部点→曲面');
    });
    t.test('内外判定', async () => {
      const k = await analyzer();
      const a = makeBox(k, 10, 10, 10);
      assert.eq(k.measure.classifyPoint([5, 5, 5], a), 'in', '内部点');
      assert.eq(k.measure.classifyPoint([50, 5, 5], a), 'out', '外部点');
    });
  }),

  describe('精确布尔运算', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }
    t.test('重叠一半的两立方体', async () => {
      const k = await analyzer();
      const a = makeBox(k, 10, 10, 10);
      const b = k.transform.applyToShape(makeBox(k, 10, 10, 10), k.transform.translation(5, 0, 0));
      assert.near(k.boolean.commonVolume(a, b), 500, 1e-9, '交集');
      assert.near(k.boolean.cutVolume(a, b), 500, 1e-9, 'A−B');
      assert.near(k.boolean.cutVolume(b, a), 500, 1e-9, 'B−A');
    });
    t.test('自身相减 = 0', async () => {
      const k = await analyzer();
      const a = makeBox(k, 10, 10, 10);
      assert.near(k.boolean.cutVolume(a, a), 0, 1e-12, 'A−A');
    });
    t.test('自身相交 = 原体积', async () => {
      const k = await analyzer();
      const a = makeBox(k, 10, 10, 10);
      assert.near(k.boolean.commonVolume(a, a), 1000, 1e-9, 'A∩A');
    });
    t.test('材料差：平移 2mm 的立方体', async () => {
      const k = await analyzer();
      const a = makeBox(k, 10, 10, 10);
      const b = k.transform.applyToShape(makeBox(k, 10, 10, 10), k.transform.translation(2, 0, 0));
      const md = k.material.diff(a, b);
      // 交集 8×10×10 = 800，多料 2×10×10 = 200，缺料 200
      assert.near(md.commonVolume, 800, 1e-9, '交集');
      assert.near(md.extraVolume, 200, 1e-9, '多料');
      assert.near(md.missingVolume, 200, 1e-9, '缺料');
      assert.lt(md.balanceError, 1e-9, '体积守恒');
    });
    t.test('材料差自检：完全相同 → 0', async () => {
      const k = await analyzer();
      const a = makeBox(k, 10, 10, 10);
      const md = k.material.diff(a, a);
      assert.near(md.extraVolume, 0, 1e-12, '多料');
      assert.near(md.missingVolume, 0, 1e-12, '缺料');
      assert.near(md.commonVolume, 1000, 1e-9, '交集');
      assert.lt(md.balanceError, 1e-9, '守恒');
    });
    t.test('带孔实体（布尔减）体积精确', async () => {
      const k = await analyzer();
      // 用 4×4×20 的方孔穿过 10³ 立方体：理论 = 1000 − 4×4×10
      const box = makeBox(k, 10, 10, 10);
      const drill = makeBox(k, 4, 4, 20);
      const holeCentered = k.transform.applyToShape(drill, k.transform.translation(3, 3, -5));
      const holed = k.boolean.cut(box, holeCentered);
      const expect = 1000 - 4 * 4 * 10;   // 840
      assert.near(k.measure.volume(holed), expect, 1e-9, '方孔体积');
      assert.near(k.measure.volume(box) - k.measure.volume(holed), 160, 1e-9, '挖掉体积');
    });
    t.test('圆柱体积精确（π r² h）', async () => {
      const k = await analyzer();
      const oc = k.oc;
      const cyl = new oc.BRepPrimAPI_MakeCylinder_1(2, 20).Shape();
      const expect = Math.PI * 4 * 20;
      assert.near(k.measure.volume(cyl), expect, 1e-6, '圆柱体积');
    });
  }),

  describe('表面采样', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }
    t.test('圆柱采样点都在表面上', async () => {
      const k = await analyzer();
      const oc = k.oc;
      const cyl = new oc.BRepPrimAPI_MakeCylinder_1(5, 10).Shape();
      const cloud = k.sampler.surfacePoints(cyl, { linearDeflection: 0.1 });
      assert.gt(cloud.count, 20, '采样点数');
      let worst = 0;
      for (let i = 0; i < cloud.count; i++) {
        const d = k.measure.distancePointToSurface(
          [cloud.xyz[i * 3], cloud.xyz[i * 3 + 1], cloud.xyz[i * 3 + 2]], cyl);
        worst = Math.max(worst, d);
      }
      assert.lt(worst, 1e-6, '采样点偏离曲面最大值');
    });
    t.test('立方体（纯平面）采样只有角点，符合预期', async () => {
      const k = await analyzer();
      const box = makeBox(k, 10, 10, 10);
      const cloud = k.sampler.surfacePoints(box, { linearDeflection: 0.1 });
      // 平面不需要内部三角点，只有 8 个角点
      assert.eq(cloud.count, 8, '平面立方体顶点数');
    });    t.test('三角形网格可用于显示', async () => {
      const k = await analyzer();
      const box = makeBox(k, 10, 10, 10);
      const mesh = k.sampler.triangles(box, { linearDeflection: 0.1 });
      assert.gt(mesh.count, 0, '三角面数');
      assert.eq(mesh.positions.length % 3, 0, '顶点坐标数');
      assert.eq(mesh.indices.length % 3, 0, '索引数');
    });
  }),
];
