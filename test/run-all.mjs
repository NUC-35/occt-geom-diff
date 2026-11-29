/**
 * 测试运行器（零依赖）
 * 用法: node test/run-all.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m',
  yellow: '\x1b[33m', cyan: '\x1b[36m', bold: '\x1b[1m',
};

let totalPass = 0, totalFail = 0, totalSkip = 0;
const failures = [];

/** 断言工具（每个测试文件都会收到） */
export const assert = {
  ok(cond, msg) {
    if (!cond) throw new Error('断言失败: ' + msg);
  },
  near(actual, expected, tol, msg) {
    if (!isFinite(actual)) throw new Error(`${msg}: 实际值不是有限数 (${actual})`);
    const d = Math.abs(actual - expected);
    if (d > tol) throw new Error(`${msg}: 期望 ${expected} ± ${tol}，实际 ${actual}（差 ${d.toExponential(3)}）`);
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
};

/** 定义一个测试组 */
export function describe(name, fn) {
  return { name, fn };
}

async function runFile(file) {
  const mod = await import(pathToFileURL(path.join(HERE, file)).href);
  const groups = mod.default || [];
  console.log('\n' + C.bold + C.cyan + '▶ ' + file + C.reset);

  for (const g of (Array.isArray(groups) ? groups : [groups])) {
    console.log('  ' + C.dim + g.name + C.reset);
    let pass = 0, fail = 0, skip = 0;
    const results = [];
    const ctx = {
      test: (label, fn2) => results.push({ label, fn: fn2 }),
      skip: (label, why) => results.push({ label, skip: true, why }),
    };
    try {
      g.fn(ctx);
    } catch (e) {
      console.log('    ' + C.red + '✗ 测试组定义出错: ' + e.message + C.reset);
      totalFail++;
      continue;
    }
    for (const r of results) {
      if (r.skip) {
        skip++;
        console.log('    ' + C.yellow + '○ ' + r.label + '  (' + (r.why || '跳过') + ')' + C.reset);
        continue;
      }
      const t0 = Date.now();
      try {
        await r.fn();
        const ms = Date.now() - t0;
        pass++;
        console.log('    ' + C.green + '✓ ' + r.label + C.reset + (ms > 50 ? C.dim + '  ' + ms + 'ms' + C.reset : ''));
      } catch (e) {
        fail++;
        failures.push(g.name + ' / ' + r.label + ': ' + e.message);
        console.log('    ' + C.red + '✗ ' + r.label + C.reset);
        console.log('      ' + C.dim + e.message + C.reset);
      }
    }
    totalPass += pass; totalFail += fail; totalSkip += skip;
    const parts = [];
    if (pass) parts.push(C.green + pass + ' 通过' + C.reset);
    if (fail) parts.push(C.red + fail + ' 失败' + C.reset);
    if (skip) parts.push(C.yellow + skip + ' 跳过' + C.reset);
    console.log('    ' + C.dim + '─ ' + C.reset + parts.join(C.dim + ' · ' + C.reset));
  }
}

async function main() {
  console.log(C.bold + 'occt-geom-diff 测试套件' + C.reset);
  const t0 = Date.now();

  const files = fs.readdirSync(HERE)
    .filter((f) => /^test-.*\.mjs$/.test(f))
    .sort();

  for (const f of files) {
    try {
      await runFile(f);
    } catch (e) {
      totalFail++;
      failures.push(f + ' (加载失败): ' + e.message);
      console.log('  ' + C.red + '✗ ' + f + ' 加载失败: ' + e.message + C.reset);
    }
  }

  const ms = Date.now() - t0;
  console.log('\n' + C.bold + '总结' + C.reset + C.dim + '  ' + (ms / 1000).toFixed(2) + 's' + C.reset);
  console.log('  ' + C.green + totalPass + ' 通过' + C.reset +
    '  ' + (totalFail ? C.red : C.dim) + totalFail + ' 失败' + C.reset +
    '  ' + C.yellow + totalSkip + ' 跳过' + C.reset);

  if (failures.length) {
    console.log('\n' + C.red + C.bold + '失败详情' + C.reset);
    failures.forEach((f) => console.log('  ' + C.red + '· ' + f + C.reset));
    process.exit(1);
  }
  console.log('\n' + C.green + C.bold + '全部通过' + C.reset);
}

main();
