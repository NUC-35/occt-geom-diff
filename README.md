# occt-geom-diff

**工程级 3D 几何差异分析——精确 B-rep 布尔、有符号偏差场、刚体配准。不做网格近似。**

[![tests](https://img.shields.io/badge/tests-76%20passed-brightgreen)]()
[![precision](https://img.shields.io/badge/precision-1e--13%20relative-blue)]()
[![kernel](https://img.shields.io/badge/kernel-OpenCascade%20WebAssembly-orange)]()

---

## 为什么需要它

市面上的「3D 模型比对」大多把 STEP 三角化成网格再做距离计算。这在工程上是不可接受的：

```
网格近似 → 精度被三角面尺寸限制（0.1~1mm）
         → 曲面被切成平面，球面和圆柱面永远对不上
         → 体积误差几个百分点
```

本项目直接用 **OpenCascade 的 B-rep 内核**（NURBS 精确曲面）：

| 项目 | 网格方案 | 本项目 |
|---|---|---|
| 体积计算 | 三角面求和，误差 ~0.5% | **B-rep 积分，相对误差 ~1e-13** |
| 最短距离 | 三角面距离，误差 ~网格尺寸 | **BRepExtrema，误差 ~1e-15 mm** |
| 布尔运算 | 不可靠（面片自交） | **BRepAlgoAPI 精确布尔** |
| 同模型比对 | 0.05~0.5mm 的假偏差 | **精确 0** |

实测（10×10×10 立方体，理论体积 1000mm³）：

```
体积      1000.000000000000 mm³   误差 2.27e-13
表面积     600.000000000000 mm²   误差 0
布尔 A∩B   500.000000000000 mm³   误差 1.14e-13
最小距离     3.700000000000 mm    误差 8.88e-16
```

---

## 核心能力

```js
import { compare } from 'occt-geom-diff';

const report = await compare({
  reference: 'template.step',      // 参考件（名义模型）
  test:      'measured.step',      // 被测件
  tolerance: { upper: 0.1, lower: -0.1 },   // 公差带 mm
});

report.registration.rms      // 配准残差 RMS（mm）
report.material.extraVolume  // 多料体积（mm³，精确布尔）
report.material.missingVolume// 缺料体积（mm³）
report.material.extraRegions // 多料区域坐标（聚类）
report.deviation.signedAbs   // 有符号偏差统计（均值/RMS/P95/最大）
report.tolerance.verdict     // 'PASS' / 'FAIL'
report.selfCheck.passed      // 自检：同模型比对应为 0
report.precision             // 精度声明（写进报告）
```

### 1. 刚体配准（48 轴对齐 + 8 PCA 主轴 + 多起点 ICP）

```js
const reg = analyzer.register.shapes(reference, test);
// reg.matrix            → 3×4 变换矩阵
// reg.mean / rms / max  → 残差（mm）
// reg.mirrorSuspected   → 是否需要镜像才能对齐（设计意图不符）
```

#### 配准残差的正确理解（专业口径）

被测件和参考件**本来就有几何差异**（多料/缺料），这些点天然离参考表面很远，
会把「平均残差」拉大。所以本库同时报告两个指标：

| 指标 | 含义 |
|---|---|
| mean / ms / max | 全部点的统计，**包含真实几何差异** |
| inlierRms / inlierMean | 只取最近 	rim 比例的点（内点），**才是配准本身的精度** |

实测（演示件：方块+凸台+盲槽，带旋转平移）：
`
mean        0.914690 mm    ← 含真实差异
inlierRms   0.000000 mm    ← 配准本身精确
inlierRatio 75%
`

精度实测（真实阀体，4621 个表面采样点）：

| 测试 | 平均残差 | 最大残差 |
|---|---|---|
| 完全相同 | **0.000000** | 0.000000 |
| 纯平移 | **0.000000** | 0.000000 |
| 绕任意轴旋转 | **0.000000** | 0.000000 |
| 旋转 + 平移 | **0.000000** | 0.000000 |
| 缩放 0.05% | 0.0127 | 0.0230 |
| 缩放 1% | 0.3074 | 1.3712 |

### 1b. 表面采样的两种方式

| 方法 | 点位置 | 用途 |
|---|---|---|
| surfacePoints() | 三角剖分顶点，**精确落在 NURBS 曲面上** | 配准（快、够密） |
| surfaceGrid() | Surface(u,v) 直接求值 + 面分类器剔除裁剪区外，**精确且覆盖平面** | 偏差分析（均匀铺点） |

纯平面体用 surfacePoints 只能采到角点（平面不需要内部三角点），
所以偏差分析默认走 surfaceGrid。

### 2. 有符号偏差场（GOM Inspect 语义）

```js
const dev = analyzer.deviation.field(reference, alignedTest);
// dev.signed[i] > 0  → 该点材料超出（多料）
// dev.signed[i] < 0  → 该点材料不足（缺料）
// dev.unsigned[i]    → 到名义曲面的绝对距离
```

用 `BRepExtrema` 精确求点到**曲面**的距离（非实体距离，否则内部点恒为 0），
再用 `BRepClass3d_SolidClassifier` 判定内外得到符号。

### 3. 材料体积差 + 空间定位

```js
const md = analyzer.material.diff(reference, alignedTest);
// md.extraVolume   → volume(test − reference) 精确值
// md.extraRegions  → [{ center:[x,y,z], bbox, pointCount }] 聚类后的区域
// md.balanceError  → 布尔自检：|common|+|extra| 与 |test| 的偏差
```

### 4. 公差判定与统计

```js
const tol = analyzer.deviation.tolerance(dev, { upper: 0.1, lower: -0.1 });
// tol.verdict     → 'PASS' | 'FAIL'
// tol.withinRatio → 合格率
// tol.overPoints  → 超上限点列表（含坐标与偏差值）

const hist = analyzer.deviation.histogram(dev);   // 色标用直方图
```

### 5. 内置自检

```js
report.selfCheck
// { registrationMean, registrationMax, extraVolume, missingVolume, passed }
```

用参考件和它自己比对，**必须全为 0**。任何非 0 都说明管线有问题。
这是本库的「可信度基石」。

---

## 安装

```bash
git clone <this-repo>
cd occt-geom-diff
npm run fetch-occt     # 下载 OpenCascade WASM（约 63MB，不进 git）
npm test               # 76 个测试
```

要求 Node.js ≥ 20（用到了 ESM、`fetch`、`node:fs` 直接读写）。

### 关于 `fetch-occt`

`opencascade.js` 官方发布的 `dist/opencascade.wasm.js` 是给打包器用的，
内部引用了 `__dirname`，在 Node ESM 里会直接抛 `ReferenceError`。

`scripts/fetch-occt.mjs` 会下载并做最小补丁（把 `__dirname` 替换成绝对路径），
使它可以被 Node 直接 `import`。**这是本项目能跑起来的前提**，已经验证可行。

---

## API

### `createAnalyzer(opts)`

```js
const analyzer = await createAnalyzer({
  vendor: './vendor',        // OCCT 运行时目录
  wasmBinary: undefined,     // 或直接传 Uint8Array
});
// 初始化约 550ms，常驻内存约 500MB
```

返回的对象挂载了所有子模块：

| 属性 | 作用 |
|---|---|
| `analyzer.loadStep(path)` | 读 STEP 为 B-rep 形状 |
| `analyzer.solids / faces / edges / vertices` | 拓扑枚举 |
| `analyzer.measure` | 体积/面积/质心/包围盒/距离/内外判定 |
| `analyzer.boolean` | Common / Cut / Fuse |
| `analyzer.transform` | 矩阵运算、形状变换、镜像 |
| `analyzer.sampler` | 表面采样（精确落点）、三角化 |
| `analyzer.register` | 刚体配准 |
| `analyzer.deviation` | 有符号偏差场、公差、直方图 |
| `analyzer.material` | 材料体积差、区域聚类 |

### `compare(opts)`

一站式：读入 → 配准 → 材料差 → 偏差场 → 公差 → 自检。
可传入已初始化的 `analyzer` 复用内核（避免重复加载 63MB WASM）。

### 底层模块（可单独 import）

```js
import { Kernel, Measure, Boolean, Transform, Sampler,
         Register, Deviation, Material, CloudIndex,
         stats, pcaCloud, kabsch, jacobiSym3, ROT48 } from 'occt-geom-diff';
```

---

## 架构

```
src/
├── kernel.mjs      OCCT 初始化、STEP 读写、拓扑枚举、表面复合体缓存
├── measure.mjs     精确度量（GProp 积分、BRepExtrema、SolidClassifier）
├── boolean.mjs     精确布尔（BRepAlgoAPI）
├── transform.mjs   3×4 仿射矩阵 ↔ gp_Trsf 桥接
├── sample.mjs      表面采样（取三角化顶点，精确落在曲面上）
├── spatial.mjs     均匀网格最近邻索引
├── math3.mjs       Jacobi 特征分解、PCA、Kabsch、轴对齐变换集合
├── register.mjs    粗配准 + 多起点 ICP
├── deviation.mjs   有符号偏差场 + 公差 + 直方图
├── material.mjs    材料体积差 + 区域聚类
└── index.mjs       公共 API（createAnalyzer / compare / 自检 / 精度声明）
```

### 三个关键实现细节（踩过的坑）

**① Kabsch 不能直接对协方差矩阵做 Jacobi 特征分解**

协方差矩阵 `H = Σ(p−p̄)(q−q̄)ᵀ` **不是对称阵**。直接 Jacobi 会得到垃圾旋转
（实测：相同点云配准残差 0.82mm 而非 0）。

正确做法：对 `HᵀH`（对称）做 Jacobi 得到右奇异向量 `V` 与奇异值 `S`，
再令 `U = H·V·S⁻¹`，`R = V·Uᵀ`，最后修正行列式为 +1。

**② 粗配准只试轴对齐朝向是不够的**

只有 48 种轴对齐变换时，30° 这类任意角旋转会停在局部极小
（实测残差 0.271mm）。加入 PCA 主轴粗配准后降到 5.3e-15。

**③ 单起点 ICP 会陷入局部极小**

改为多起点：56 个候选全部打分，取最优 6 个各自跑 ICP，选最终残差最小。

---

## 精度与限制

**精度声明**（每次 `compare()` 都会返回，便于写进报告）：

```
内核            OpenCascade (WebAssembly)
体积计算        B-rep 积分（GProp），实测相对误差 ~1e-13
距离计算        BRepExtrema，实测误差 ~1e-15 mm 量级
布尔运算        BRepAlgoAPI 精确布尔，体积守恒误差 ~1e-13 相对
配准采样        三角剖分顶点（精确在 NURBS 曲面上），0.05mm 只控制点密度
```

**限制**：

- 输入必须是有效 **B-rep 实体**（STEP AP203/AP214）。STL/OBJ 网格不支持精确模式。
- 配准是**刚体配准**，不含变形分析（非刚体需要另做自由形状配准）。
- **镜像件**默认会被标记 `mirrorSuspected`，因为镜像违反设计意图；
  是否放行由调用方决定。
- 布尔运算对**自交/退化几何**敏感，`material.balanceError` 可作为健康度指标。
- 初始化需要 ~500MB 内存（63MB WASM + OCCT 工作内存），不适合极低配环境。

---

## 测试

```bash
npm test
```

```
76 通过  0 失败
```

覆盖：线性代数（15）、空间索引（8）、精确度量与布尔（15）、
配准精度（10）、偏差场与材料差（20）、一站式流程（2）、变换工具（6）。

所有几何测试都用 **OCCT 生成的、理论值已知的形状**（立方体、圆柱、布尔组合），
不依赖外部 CAD 文件，clone 下来即可验证。

---

## 许可证

- **本项目代码**：MIT
- **OpenCascade.js / OCCT**：LGPL-2.1（WASM 运行时，通过 `npm run fetch-occt` 按需下载，不随仓库分发）

如果要在闭源商业产品中使用，请注意 LGPL 的动态链接要求；
OCCT 官方对 WebAssembly 动态加载的合规性有专门说明。

---

## 路线图

- [ ] 自由形状（非刚体）配准：CPD / NURBS 变形
- [ ] GD&T 计算：平面度、圆柱度、位置度
- [ ] 报告导出：PDF / CSV
- [ ] 多实体装配级比对（按零件名配对）
- [ ] Web Worker 版本（浏览器内运行，无需本地安装）
- [ ] 增量布尔（大模型分块，降低内存峰值）

---

## 相关项目

- [opencascade.js](https://github.com/donalffons/opencascade.js) — OCCT 的 WebAssembly 移植
- [OpenCascade](https://www.opencascade.com/) — 开源 B-rep 几何内核
