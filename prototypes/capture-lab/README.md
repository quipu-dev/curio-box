# capture-lab · 截图保真回归实验室

子文件工件「定格封面」的保真验收台。它不模拟实现，而是直接加载主仓库里真实的
`DocumentInliner` 与 `capture-harness`，跑完「加载期自包含化 → 快照 → 光栅化」全链路，
再把结果和浏览器合成器的输出逐像素对比。

## 运行

```bash
# 仓库根目录
pnpm test:capture

# 只想打开实验台手动观察（复用根目录的 vite）
npx vite --config prototypes/capture-lab/vite.config.ts
```

失败时退出码为 1，可直接接入 CI。

## 判定标准

| 指标 | 阈值 | 含义 |
|---|---|---|
| 平均像素差 | ≤ 2.0 | 整体亮度/色彩偏移 |
| 差异像素占比（Δ > 16） | ≤ 2.0% | 结构性缺失会远超此值 |
| 透明像素 | = 0 | 封面必须铺白底，不能带 alpha |
| 外部 URL 残留 | 无 | 自包含化必须彻底 |
| 未内联资源 | 0 | `report.skipped` 为空 |

正常样本的实测值在 0.26~1.38、0.12%~0.90%；而「退化成只截画布」这类结构性回归
会把平均差推到 30 以上，因此阈值有足够区分度。

## 真值从哪来

真值取 Playwright 的 `element.screenshot()`——也就是浏览器合成器对同一个 iframe 的
实际绘制结果。这不是"另一个截图实现"，而是像素级基准，所以对比结果直接回答
「用户看见的，和封面存下来的，是不是同一张图」。

## 目录

```
capture-lab/
├── index.html            # 实验台页面：调用真实 inliner + harness
├── run.mjs               # 驱动：启动 Vite、跑样本、逐像素对比、写报告
├── vite.config.ts        # root 指向本目录，@ 别名复用主仓库 src
├── fixtures/             # 样本工件
│   ├── assets/           # 外链 CSS / 字体 / 图片（用于验证内联）
│   ├── typography.html   # 外链样式表 + 字体 + 图片 + 背景图
│   ├── transparent.html  # 未声明背景 → 必须得白底
│   ├── canvas-overlay.html # 画布 + DOM 混合，防「只剩画布」回归
│   ├── scroll-form.html  # 滚动位置与表单运行时状态
│   └── webgl.html        # WebGL 只绘制一次，验证 preserveDrawingBuffer 注入
└── report/               # 运行产物（capture / reference / diff），已 gitignore
```

## 新增样本

1. 在 `fixtures/` 放一个 `.html`，保持**纯静态**（不要动画、不要随机数、不要异步渲染），
   否则参考图与截图会取到不同帧，差异没有意义。
2. 需要引用外链资源时用 `__BASE__` 占位符，实验台会替换成当前服务地址，例如：
   `<img src="__BASE__/assets/stripes.png">`。
3. 在 `run.mjs` 的 `FIXTURES` 里登记。
4. 先跑一次确认通过；如果新样本的差异天然偏高（例如文字极多），先确认 `report/*-diff.png`
   里红点只落在字形边缘，再考虑是否调整阈值——**不要为了让测试变绿而放宽到失去意义**。

## 已知差异来源

- **文字边缘**：实时视图走 LCD 次像素抗锯齿，`foreignObject` 光栅化走灰度抗锯齿，
  字形边缘会有 1px 级别的差异，这是主要的差异像素来源。
- **UA 控件细节**：`textarea` 右下角的缩放抓手在 `foreignObject` 中不绘制。
- 这两类都只影响亚像素观感，不影响「内容是否丢失」——后者才是本实验室要守住的底线。
