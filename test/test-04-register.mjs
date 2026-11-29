/**
 * 配准集成测试（真实 B-rep 形状）
 *
 * 核心判据：对「刚体变换后的同一个零件」，配准后残差必须为 0。
 * 这是整个分析结果可信度的地基。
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

/** 造一个有明确非对称性的测试零件：方块 + 一个偏置小凸台 */
async function makePart(k) {
  const oc = k.oc;
  const body = new oc.BRepPrimAPI_MakeBox_1(40, 20, 10).Shape();
  const boss = new oc.BRepPrimAPI_MakeBox_1(10, 6, 6).Shape();
  const bossMoved = k.transform.applyToShape(boss, k.transform.translation(5, 4, 10));
  const hole = new oc.BRepPrimAPI_MakeCylinder_1(3, 20).Shape();
  const holeMoved = k.transform.applyToShape(hole, k.transform.translation(30, 10, -5));
  let s = k.boolean.fuse(body, bossMoved);
  s = k.boolean.cut(s, holeMoved);
  return s;
}

export default [
  describe('配准精度（真实 B-rep）', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT 运行时', '先运行 npm run fetch-occt'); return; }

    t.test('完全相同 → 残差精确 0', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      const r = k.register.shapes(part, part, { sampleDeflection: 0.2 });
      assert.near(r.mean, 0, 1e-9, '平均残差');
      assert.near(r.max, 0, 1e-9, '最大残差');
      assert.ok(r.isProperRotation, '应为纯旋转');
    });

    t.test('平移后 → 残差精确 0', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      const moved = k.transform.applyToShape(part, k.transform.translation(137.5, -62.25, 41.75));
      const r = k.register.shapes(part, moved, { sampleDeflection: 0.2 });
      assert.near(r.mean, 0, 1e-9, '平均残差');
      assert.near(r.max, 0, 1e-9, '最大残差');
    });

    t.test('绕任意轴旋转 → 残差精确 0', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      const rot = k.transform.applyToShape(part, k.transform.rotation([1, 2, 3], 47.3));
      const r = k.register.shapes(part, rot, { sampleDeflection: 0.2 });
      assert.near(r.mean, 0, 1e-9, '平均残差');
      assert.near(r.max, 0, 1e-9, '最大残差');
    });

    t.test('旋转 + 平移 → 残差精确 0', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      const m = k.transform.multiply(
        k.transform.translation(80, 25, -30),
        k.transform.rotation([0.3, 1, 0.2], 73.1)
      );
      const moved = k.transform.applyToShape(part, m);
      const r = k.register.shapes(part, moved, { sampleDeflection: 0.2 });
      assert.near(r.mean, 0, 1e-9, '平均残差');
      assert.near(r.max, 0, 1e-9, '最大残差');
    });

    t.test('缩放 0.1% → 残差反映真实尺寸差', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      // 手动缩放 B-rep
      const oc = k.oc;
      const trsf = new oc.gp_Trsf_1();
      trsf.SetScale(new oc.gp_Pnt_3(0, 0, 0), 1.001);
      const scaled = new oc.BRepBuilderAPI_Transform_2(part, trsf, true).Shape();
      const r = k.register.shapes(part, scaled, { sampleDeflection: 0.2 });
      // 40mm 的零件缩 0.1% → 约 0.04mm 的尺度差异
      assert.gt(r.mean, 0.0005, '残差应显著大于 0');
      assert.lt(r.mean, 0.5, '残差应远小于零件尺寸');
    });

    t.test('镜像件被标记为 mirrorSuspected', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      const mirrored = k.transform.applyToShape(part, k.transform.mirror('x'));
      const r = k.register.shapes(part, mirrored, { sampleDeflection: 0.2 });
      // 镜像件可以被含反射的变换完美对齐，但必须被标记出来
      assert.near(r.mean, 0, 1e-9, '残差');
      assert.ok(!r.isProperRotation, '变换不是纯旋转');
      assert.ok(r.mirrorSuspected, '应标记 mirrorSuspected');
    });
    t.test('正常件不被误标 mirrorSuspected', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      const moved = k.transform.applyToShape(part, k.transform.rotation([1, 2, 0], 51));
      const r = k.register.shapes(part, moved, { sampleDeflection: 0.2 });
      assert.ok(r.isProperRotation, '应为纯旋转');
      assert.ok(!r.mirrorSuspected, '不应标记镜像');
    });

    t.test('配准后形状体积不变', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      const v0 = k.measure.volume(part);
      const moved = k.transform.applyToShape(part, k.transform.rotation([1, 1, 1], 33));
      const r = k.register.shapes(part, moved, { sampleDeflection: 0.2 });
      const v1 = k.measure.volume(r.alignedShape);
      assert.near(v1, v0, Math.abs(v0) * 1e-9, '配准前后体积');
    });

    t.test('配准后材料差为 0（同零件）', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      const moved = k.transform.applyToShape(part, k.transform.translation(50, -20, 10));
      const r = k.register.shapes(part, moved, { sampleDeflection: 0.2 });
      const md = k.material.diff(part, r.alignedShape);
      assert.lt(md.extraVolume, 1e-6, '多料体积');
      assert.lt(md.missingVolume, 1e-6, '缺料体积');
    });
  }),

  describe('变换工具', (t) => {
    if (!hasVendor) { t.skip('需要 OCCT', ''); return; }

    t.test('矩阵求逆：M·M⁻¹ = I', async () => {
      const k = await analyzer();
      const m = k.transform.multiply(
        k.transform.translation(10, 20, 30),
        k.transform.rotation([0.5, 1, 0.3], 61)
      );
      const inv = k.transform.invert(m);
      const prod = k.transform.multiply(m, inv);
      const I = k.transform.identity();
      for (let i = 0; i < 12; i++) assert.near(prod[i], I[i], 1e-9, '分量' + i);
    });

    t.test('行列式：旋转=+1，镜像=-1', async () => {
      const k = await analyzer();
      assert.near(k.transform.determinant(k.transform.rotation([0, 0, 1], 37)), 1, 1e-12, '旋转 det');
      assert.near(k.transform.determinant(k.transform.mirror('x')), -1, 1e-12, '镜像 det');
      assert.ok(k.transform.isProperRotation(k.transform.rotation([1, 1, 0], 20)), '旋转是纯旋转');
      assert.ok(!k.transform.isProperRotation(k.transform.mirror('z')), '镜像不是纯旋转');
    });

    t.test('点云变换与形状变换一致', async () => {
      const k = await analyzer();
      const part = await makePart(k);
      const m = k.transform.rotation([1, 0, 1], 29);
      const cloud = k.sampler.surfacePoints(part, { linearDeflection: 0.5 });
      const moved = k.transform.applyToCloud(cloud.xyz, m);
      const movedShape = k.transform.applyToShape(part, m);
      // 变换后点云应仍落在变换后形状的表面上
      let worst = 0;
      for (let i = 0; i < Math.min(50, cloud.count); i++) {
        const d = k.measure.distancePointToSurface(
          [moved[i * 3], moved[i * 3 + 1], moved[i * 3 + 2]], movedShape);
        worst = Math.max(worst, d);
      }
      assert.lt(worst, 1e-6, '点与形状变换一致性');
    });
  }),
];
