/**
 * harness.mjs —— 测试框架（断言 + describe）
 *
 * 注意：这里只放框架，不放运行逻辑。
 * 运行器在 run-all.mjs，避免测试文件 import 时触发递归执行。
 */

export const assert = {
  ok(cond, msg) {
    if (!cond) throw new Error('断言失败: ' + msg);
  },
  near(actual, expected, tol, msg) {
    if (typeof actual !== 'number' || !isFinite(actual)) {
      throw new Error(`${msg}: 实际值不是有限数 (${actual})`);
    }
    const d = Math.abs(actual - expected);
    if (d > tol) {
      throw new Error(`${msg}: 期望 ${expected} ± ${tol}，实际 ${actual}（差 ${d.toExponential(3)}）`);
    }
  },
  eq(actual, expected, msg) {
    if (actual !== expected) throw new Error(`${msg}: 期望 ${expected}，实际 ${actual}`);
  },
  lt(actual, limit, msg) {
    if (!(actual < limit)) throw new Error(`${msg}: 期望 < ${limit}，实际 ${actual}`);
  },
  gt(actual, limit, msg) {
    if (!(actual > limit)) throw new Error(`${msg}: 期望 > ${limit}，实际 ${actual}`);
  },
  lte(actual, limit, msg) {
    if (!(actual <= limit)) throw new Error(`${msg}: 期望 <= ${limit}，实际 ${actual}`);
  },
  gte(actual, limit, msg) {
    if (!(actual >= limit)) throw new Error(`${msg}: 期望 >= ${limit}，实际 ${actual}`);
  },
};

/** 定义一个测试组，fn 接收 { test, skip } */
export function describe(name, fn) {
  return { name, fn };
}
