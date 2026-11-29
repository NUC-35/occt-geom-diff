#!/usr/bin/env node
/**
 * 下载并准备 OpenCascade.js 运行时
 *
 * 为什么需要这一步：
 *   opencascade.js 发布的 dist/opencascade.wasm.js 是给打包器（webpack 等）用的，
 *   它内部引用了 `__dirname`，在 Node 的 ESM 环境下会直接抛 ReferenceError。
 *   这个脚本把它下载下来、做最小改动（把 __dirname 替换成固定值），
 *   使它能直接在 Node 里用。
 *
 * 用法：
 *   node scripts/fetch-occt.mjs            # 下载到 vendor/
 *   node scripts/fetch-occt.mjs --force    # 强制重新下载
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const VENDOR = path.join(ROOT, 'vendor');
const VERSION = '1.1.1';
const BASE = `https://unpkg.com/opencascade.js@${VERSION}/dist`;

const FILES = [
  { name: 'opencascade.wasm.js', url: `${BASE}/opencascade.wasm.js`, patch: true },
  { name: 'opencascade.wasm.wasm', url: `${BASE}/opencascade.wasm.wasm`, patch: false },
];

const force = process.argv.includes('--force');

function human(n) {
  if (n > 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n > 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function main() {
  fs.mkdirSync(VENDOR, { recursive: true });
  console.log('occt-geom-diff / 准备 OpenCascade.js v' + VERSION);

  for (const f of FILES) {
    const dest = path.join(VENDOR, f.name);
    if (fs.existsSync(dest) && !force) {
      console.log('  ✓ 已存在 ' + f.name + '  (' + human(fs.statSync(dest).size) + ')');
      continue;
    }
    process.stdout.write('  ↓ 下载 ' + f.name + ' ... ');
    const buf = await download(f.url);
    let out = buf;
    if (f.patch) {
      // 把 ESM 里不存在的 __dirname 替换成固定字符串，使 Node 能直接 import
      const src = buf.toString('utf8');
      const fixed = src.split('__dirname').join(JSON.stringify(VENDOR.replace(/\\/g, '/')));
      out = Buffer.from(fixed, 'utf8');
      const n = src.split('__dirname').length - 1;
      process.stdout.write(human(buf.length) + '  (打补丁: ' + n + ' 处 __dirname) ');
    } else {
      process.stdout.write(human(buf.length) + '  ');
    }
    fs.writeFileSync(dest, out);
    console.log('✓');
  }

  // 写一个小清单，方便库运行时定位
  const manifest = {
    version: VERSION,
    vendor: VENDOR.replace(/\\/g, '/'),
    files: FILES.map((f) => f.name),
    preparedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(VENDOR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log('  ✓ 完成，vendor 目录：' + VENDOR);
  console.log('    下一步: npm test');
}

main().catch((e) => {
  console.error('  ✗ 失败: ' + e.message);
  process.exit(1);
});
