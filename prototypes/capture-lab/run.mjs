/**
 * 截图保真回归：真实 DocumentInliner + 真实 capture-harness，端到端跑「实时视图 vs 截图」。
 *
 * 真值（golden）取 Playwright 的元素截图——即浏览器合成器的输出。
 * 判定不看「像不像」，只看像素差与透明像素数；失败退出码非 0。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const reportDir = path.join(here, 'report');

const FIXTURES = [
  { name: 'typography', desc: '外链样式表 / 字体 / 图片 / 背景图' },
  { name: 'transparent', desc: '未声明背景的页面（应得白底而非透明）' },
  { name: 'canvas-overlay', desc: '画布与 DOM 混合（防「只剩画布」回归）' },
  { name: 'scroll-form', desc: '滚动位置与表单运行时状态' },
  { name: 'webgl', desc: 'WebGL 只绘制一次（验证 preserveDrawingBuffer 注入）' },
];

/**
 * 阈值来自实测：正常样本平均差 0.3~1.4，差异像素占比 0.1%~0.9%。
 * 差异几乎全部来自文字边缘的亚像素抗锯齿，故留一倍余量。
 * 结构性回归（例如退化成「只截画布」）会把平均差推到 30 以上。
 */
const THRESHOLDS = {
  mean: 2.0,
  pct16: 2.0,
  transparentPixels: 0,
};

async function startLab() {
  const server = await createServer({
    configFile: path.join(here, 'vite.config.ts'),
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0];
  if (!url) throw new Error('capture-lab 开发服务器启动失败');
  return { server, url: url.replace(/\/$/, '') };
}

async function compareInPage(page, capture, reference) {
  return page.evaluate(
    async ({ aB64, aMime, bB64, bMime }) => {
      const decode = async (b64, mime) => {
        const response = await fetch(`data:${mime};base64,${b64}`);
        return createImageBitmap(await response.blob());
      };

      const [captureImage, referenceImage] = await Promise.all([
        decode(aB64, aMime),
        decode(bB64, bMime),
      ]);

      const width = Math.min(captureImage.width, referenceImage.width);
      const height = Math.min(captureImage.height, referenceImage.height);

      const draw = (image) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0, width, height);
        return ctx.getImageData(0, 0, width, height).data;
      };

      const a = draw(captureImage);
      const b = draw(referenceImage);

      let sum = 0;
      let over16 = 0;
      let over48 = 0;
      let transparent = 0;

      const diffCanvas = document.createElement('canvas');
      diffCanvas.width = width;
      diffCanvas.height = height;
      const diffCtx = diffCanvas.getContext('2d');
      const diffImage = diffCtx.createImageData(width, height);

      for (let i = 0; i < width * height; i++) {
        const o = i * 4;
        if (a[o + 3] < 255) transparent++;
        const delta =
          (Math.abs(a[o] - b[o]) + Math.abs(a[o + 1] - b[o + 1]) + Math.abs(a[o + 2] - b[o + 2])) /
          3;
        sum += delta;
        if (delta > 16) over16++;
        if (delta > 48) over48++;
        diffImage.data[o] = delta > 24 ? 255 : 255 - Math.min(255, delta * 8);
        diffImage.data[o + 1] = 255 - Math.min(255, delta * 8);
        diffImage.data[o + 2] = 255 - Math.min(255, delta * 8);
        diffImage.data[o + 3] = 255;
      }
      diffCtx.putImageData(diffImage, 0, 0);

      return {
        width,
        height,
        referenceWidth: referenceImage.width,
        referenceHeight: referenceImage.height,
        captureWidth: captureImage.width,
        captureHeight: captureImage.height,
        mean: sum / (width * height),
        pct16: (over16 / (width * height)) * 100,
        pct48: (over48 / (width * height)) * 100,
        transparent,
        diffB64: diffCanvas.toDataURL('image/png').split(',')[1],
      };
    },
    {
      aB64: capture.b64,
      aMime: capture.mime,
      bB64: reference.toString('base64'),
      bMime: 'image/png',
    },
  );
}

function pad(value, width) {
  return String(value).padEnd(width, ' ');
}

async function main() {
  await mkdir(reportDir, { recursive: true });
  const { server, url } = await startLab();
  const browser = await chromium.launch();
  const results = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1100, height: 900 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => console.error('[pageerror]', error.message));

    for (const fixture of FIXTURES) {
      process.stdout.write(`\n▶ ${fixture.name} — ${fixture.desc}\n`);
      try {
        await page.goto(`${url}/index.html`);
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 20000 });

        const capture = await page.evaluate((name) => window.__run(name), fixture.name);
        const frame = await page.$('#host iframe');
        if (!frame) throw new Error('未找到沙箱 iframe');
        const reference = await frame.screenshot();

        const stats = await compareInPage(page, capture, reference);

        await writeFile(
          path.join(reportDir, `${fixture.name}-capture.webp`),
          Buffer.from(capture.b64, 'base64'),
        );
        await writeFile(path.join(reportDir, `${fixture.name}-reference.png`), reference);
        await writeFile(
          path.join(reportDir, `${fixture.name}-diff.png`),
          Buffer.from(stats.diffB64, 'base64'),
        );

        const reasons = [];
        if (stats.mean > THRESHOLDS.mean)
          reasons.push(`平均像素差 ${stats.mean.toFixed(2)} 超阈值`);
        if (stats.pct16 > THRESHOLDS.pct16)
          reasons.push(`显著差异像素 ${stats.pct16.toFixed(2)}% 超阈值`);
        if (stats.transparent > THRESHOLDS.transparentPixels)
          reasons.push(`截图含 ${stats.transparent} 个透明像素`);
        if (capture.externalLeft) reasons.push('编译产物仍残留外部 URL');
        if (capture.report.skipped.length > 0)
          reasons.push(`资源未内联: ${capture.report.skipped.map((s) => s.url).join(', ')}`);
        if (
          stats.captureWidth !== stats.referenceWidth ||
          stats.captureHeight !== stats.referenceHeight
        )
          reasons.push('截图与真值尺寸不一致');

        results.push({
          fixture,
          capture,
          stats,
          ok: reasons.length === 0,
          reasons,
        });
      } catch (error) {
        results.push({
          fixture,
          capture: null,
          stats: null,
          ok: false,
          reasons: [error instanceof Error ? error.message : String(error)],
        });
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }

  console.log('\n样本              内联    尺寸            透明像素  平均差   >16%    结果');
  console.log('─'.repeat(78));
  for (const { fixture, capture, stats, ok, reasons } of results) {
    const inline = capture ? `${capture.report.inlined}/${capture.report.total}` : '-';
    const size = stats ? `${stats.captureWidth}×${stats.captureHeight}` : '-';
    const transparent = stats ? String(stats.transparent) : '-';
    const mean = stats ? stats.mean.toFixed(2) : '-';
    const pct16 = stats ? `${stats.pct16.toFixed(2)}%` : '-';
    console.log(
      `${pad(fixture.name, 17)}${pad(inline, 8)}${pad(size, 16)}${pad(transparent, 10)}${pad(mean, 8)}${pad(pct16, 9)}${ok ? 'PASS' : 'FAIL'}`,
    );
    for (const reason of reasons) console.log(`  ✗ ${reason}`);
  }

  const failed = results.filter((result) => !result.ok);
  console.log(
    `\n${results.length - failed.length}/${results.length} 通过 · 报告目录 ${path.relative(process.cwd(), reportDir)}`,
  );
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
