import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Plugin, defineConfig } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const fixturesDir = path.join(here, 'fixtures');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.js': 'application/javascript; charset=utf-8',
};

/**
 * 以「静态文件」原样提供 fixtures。
 *
 * 不能让 Vite 直接服务 `.css`：开发服务器会把样式表转换成 JS 模块，
 * 截图实验室取到的就不是 CSS 原文，`url()` 也会被重写成绝对路径，
 * 从而无法验证「相对路径解析 + 内联」这条链路。
 */
function rawFixturesPlugin(): Plugin {
  return {
    name: 'capture-lab-raw-fixtures',
    configureServer(server) {
      server.middlewares.use('/raw', (req, res, next) => {
        const requestPath = decodeURIComponent((req.url ?? '').split('?')[0]);
        const filePath = path.join(
          fixturesDir,
          path.normalize(requestPath).replace(/^([/\\])+/, ''),
        );

        if (!filePath.startsWith(fixturesDir)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }

        const type = MIME[path.extname(filePath).toLowerCase()];
        if (!type) {
          next();
          return;
        }

        res.setHeader('Content-Type', type);
        createReadStream(filePath)
          .on('error', () => {
            res.statusCode = 404;
            res.end('Not Found');
          })
          .pipe(res);
      });
    },
  };
}

/**
 * capture-lab 的 Vite 配置：
 * - root 指向实验室自身，`/raw/*` 由中间件原样返回 fixtures
 * - 通过 `@` 别名复用主仓库的 DocumentInliner 与 capture-harness，避免复制实现
 */
export default defineConfig({
  root: here,
  base: './',
  plugins: [rawFixturesPlugin()],
  resolve: {
    alias: {
      '@': path.join(repoRoot, 'src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.CAPTURE_LAB_PORT || 5288),
    strictPort: true,
    fs: {
      allow: [repoRoot],
    },
  },
});
