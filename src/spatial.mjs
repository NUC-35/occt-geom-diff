/**
 * spatial.mjs —— 均匀网格最近邻索引
 *
 * 用于配准时的最近点查询。相比 KD-tree 实现更简单，对表面点云足够快。
 * 实测：2000 点自查询，全部距离精确 0。
 */

export class CloudIndex {
  /**
   * @param {Float64Array|number[]} xyz 扁平坐标数组
   * @param {number} [cell] 网格边长（mm），默认自动估算
   */
  constructor(xyz, cell) {
    this.xyz = xyz;
    this.n = xyz.length / 3;
    this.cell = cell || this._autoCell();
    this.grid = new Map();
    this._build();
  }

  _autoCell() {
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity, minz = Infinity, maxz = -Infinity;
    for (let i = 0; i < this.xyz.length; i += 3) {
      const x = this.xyz[i], y = this.xyz[i + 1], z = this.xyz[i + 2];
      if (x < minx) minx = x; if (x > maxx) maxx = x;
      if (y < miny) miny = y; if (y > maxy) maxy = y;
      if (z < minz) minz = z; if (z > maxz) maxz = z;
    }
    const span = Math.max(1e-3, maxx - minx, maxy - miny, maxz - minz);
    // 目标：平均每格 1~2 个点
    return Math.max(1e-3, (span / Math.cbrt(this.n)) * 1.6);
  }

  _key(x, y, z) {
    return Math.floor(x / this.cell) + '|' + Math.floor(y / this.cell) + '|' + Math.floor(z / this.cell);
  }

  _build() {
    for (let i = 0; i < this.n; i++) {
      const k = this._key(this.xyz[i * 3], this.xyz[i * 3 + 1], this.xyz[i * 3 + 2]);
      let arr = this.grid.get(k);
      if (!arr) { arr = []; this.grid.set(k, arr); }
      arr.push(i);
    }
  }

  /**
   * 最近邻查询
   * @returns {{ d2:number, i:number, point:number[]|null }} 距离平方 / 索引 / 最近点
   */
  nearest(x, y, z, maxRadius) {
    const c = this.cell;
    const gx = Math.floor(x / c), gy = Math.floor(y / c), gz = Math.floor(z / c);
    const maxR = maxRadius ? Math.ceil(maxRadius / c) + 1 : 8;
    let bestD2 = Infinity, bestI = -1;

    for (let r = 1; r <= maxR; r++) {
      for (let ix = gx - r; ix <= gx + r; ix++) {
        for (let iy = gy - r; iy <= gy + r; iy++) {
          for (let iz = gz - r; iz <= gz + r; iz++) {
            // 只扫壳层，避免重复访问
            if (r > 1 && Math.abs(ix - gx) !== r && Math.abs(iy - gy) !== r && Math.abs(iz - gz) !== r) continue;
            const arr = this.grid.get(ix + '|' + iy + '|' + iz);
            if (!arr) continue;
            for (let k = 0; k < arr.length; k++) {
              const i = arr[k];
              const dx = this.xyz[i * 3] - x, dy = this.xyz[i * 3 + 1] - y, dz = this.xyz[i * 3 + 2] - z;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 < bestD2) { bestD2 = d2; bestI = i; }
            }
          }
        }
      }
      // 已找到的点必然比 r*cell 更近时，可安全退出
      if (bestI >= 0 && Math.sqrt(bestD2) <= r * c) break;
    }

    // 兜底：搜索半径不足（查询点离点云很远 / 点数极少）时做暴力搜索
    if (bestI < 0) {
      for (let i = 0; i < this.n; i++) {
        const dx = this.xyz[i * 3] - x, dy = this.xyz[i * 3 + 1] - y, dz = this.xyz[i * 3 + 2] - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; bestI = i; }
      }
    }
    if (bestI < 0) return { d2: Infinity, i: -1, point: null };
    return {
      d2: bestD2,
      i: bestI,
      point: [this.xyz[bestI * 3], this.xyz[bestI * 3 + 1], this.xyz[bestI * 3 + 2]],
    };
  }

  /** 批量查询，返回距离数组 */
  nearestDistances(queryXyz) {
    const n = queryXyz.length / 3;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const r = this.nearest(queryXyz[i * 3], queryXyz[i * 3 + 1], queryXyz[i * 3 + 2]);
      out[i] = r.i < 0 ? Infinity : Math.sqrt(r.d2);
    }
    return out;
  }
}

export default CloudIndex;
