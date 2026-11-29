/**
 * 空间索引单元测试（不需要 OCCT）
 */
import { describe, assert } from './harness.mjs';
import { CloudIndex } from '../src/spatial.mjs';

function grid(n) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      pts.push(i * 1.0, j * 1.0, 0);
    }
  }
  return Float64Array.from(pts);
}

export default [
  describe('CloudIndex 自查询', (t) => {
    t.test('每个点到自己的距离为 0', () => {
      const c = grid(30);
      const idx = new CloudIndex(c);
      let worst = 0;
      for (let i = 0; i < c.length / 3; i++) {
        const r = idx.nearest(c[i * 3], c[i * 3 + 1], c[i * 3 + 2]);
        worst = Math.max(worst, Math.sqrt(r.d2));
      }
      assert.eq(worst, 0, '最大自查询距离');
    });

    t.test('网格点上的精确命中', () => {
      const c = grid(20);
      const idx = new CloudIndex(c);
      const r = idx.nearest(5, 7, 0);
      assert.near(Math.sqrt(r.d2), 0, 1e-12, '距离');
      assert.near(c[r.i * 3], 5, 1e-12, 'x');
      assert.near(c[r.i * 3 + 1], 7, 1e-12, 'y');
    });

    t.test('格心查询返回最近格点', () => {
      const c = Float64Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0]);
      const idx = new CloudIndex(c);
      const r = idx.nearest(0.4, 0.3, 0);
      assert.near(Math.sqrt(r.d2), Math.hypot(0.4, 0.3), 1e-12, '距离');
      assert.near(c[r.i * 3], 0, 1e-12, '最近点 x');
    });

    t.test('远点仍能找到最近', () => {
      const c = grid(10);
      const idx = new CloudIndex(c);
      const r = idx.nearest(100, 100, 100);
      assert.ok(r.i >= 0, '应找到点');
      const expected = Math.hypot(100 - 9, 100 - 9, 100);
      assert.near(Math.sqrt(r.d2), expected, 1e-9, '距离');
    });

    t.test('批量查询一致性', () => {
      const c = grid(15);
      const idx = new CloudIndex(c);
      const q = Float64Array.from([1.2, 3.4, 0, 7.8, 9.1, 0]);
      const ds = idx.nearestDistances(q);
      assert.eq(ds.length, 2, '结果数量');
      const r0 = idx.nearest(1.2, 3.4, 0);
      assert.near(ds[0], Math.sqrt(r0.d2), 1e-12, '第一个查询一致');
    });
  }),

  describe('CloudIndex 边界情况', (t) => {
    t.test('单点云', () => {
      const idx = new CloudIndex(Float64Array.from([1, 2, 3]));
      const r = idx.nearest(0, 0, 0);
      assert.near(Math.sqrt(r.d2), Math.hypot(1, 2, 3), 1e-12, '距离');
    });
    t.test('共面点云（退化包围盒）', () => {
      const pts = [];
      for (let i = 0; i < 50; i++) pts.push(i, 0, 0);
      const idx = new CloudIndex(Float64Array.from(pts));
      const r = idx.nearest(25.2, 0, 0);
      assert.ok(Math.abs(Math.sqrt(r.d2) - 0.2) < 1e-9, '距离应为 0.2');
    });
    t.test('极密点云自动估格距', () => {
      const pts = [];
      for (let i = 0; i < 5000; i++) pts.push((i % 70) * 0.01, Math.floor(i / 70) * 0.01, 0);
      const idx = new CloudIndex(Float64Array.from(pts));
      assert.gt(idx.cell, 0, '格距');
      assert.lt(idx.cell, 1, '格距不应过大');
    });
  }),
];
