import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import {
  artifactCard,
  createArtifact,
  openInspector,
  readOpfsFile,
  waitForArtifactRevision,
  waitForOpfsFile,
  writeOpfsFile,
} from './helpers';

test.describe('curio-box 关键旅程', () => {
  test('冷启动：OPFS 空工作区可正常渲染空态，无页面异常', async ({ page }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (error) => pageErrors.push(error));

    await page.goto('/');

    await expect(page.getByText('未匹配到符合检索条件的工件')).toBeVisible();
    await expect(page.getByRole('button', { name: '标本工件' })).toBeVisible();
    await expect(page.getByRole('button', { name: '策展画册' })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('新建工件：乐观展示后落盘到 OPFS，刷新仍然存在', async ({ page }) => {
    await page.goto('/');
    const filename = await createArtifact(page, 'E2E 持久化工件', {
      tags: '形态:canvas 状态:新建',
      description: '刷新后仍应存在',
    });

    expect(await readOpfsFile(page, filename)).toContain('<!--@curio');
    await waitForOpfsFile(page, '.gallery/workspace.json');

    await page.reload();
    await expect(artifactCard(page, filename)).toBeVisible();
    await expect(artifactCard(page, filename)).toContainText('E2E 持久化工件');
  });

  test('外部导入：OPFS 根目录直接出现 HTML 时，reconcile 自动补齐沙箱、符印与快照', async ({
    page,
  }) => {
    await page.goto('/');
    const externalHtml = `<!DOCTYPE html>
<html><head><title>外部注入</title></head><body><h1>External</h1></body></html>`;
    await writeOpfsFile(page, 'external-e2e.html', externalHtml);

    await page.reload();

    const card = artifactCard(page, 'external-e2e.html');
    await expect(card).toBeVisible();
    await expect(card).toContainText('external-e2e');
    await expect(card).toContainText('形态:原生html');

    const rootHtml = await readOpfsFile(page, 'external-e2e.html');
    expect(rootHtml).toContain('<!--@curio');

    const bundleIds = await page.evaluate(async () => {
      const root = await (
        navigator as unknown as { storage: StorageManager }
      ).storage.getDirectory();
      const gallery = await root.getDirectoryHandle('.gallery');
      const artifacts = await gallery.getDirectoryHandle('artifacts');
      const ids: string[] = [];
      for await (const entry of (
        artifacts as unknown as {
          values: () => AsyncIterable<FileSystemDirectoryHandle>;
        }
      ).values()) {
        if (entry.kind === 'directory') ids.push(entry.name);
      }
      return ids;
    });
    expect(bundleIds.length).toBe(1);
    await waitForOpfsFile(page, `.gallery/artifacts/${bundleIds[0]}/snapshots/rev-0001.snapshot`);
  });

  test('检视器：标签与描述失焦保存后落盘，刷新后仍可读回', async ({ page }) => {
    await page.goto('/');
    const filename = await createArtifact(page, 'E2E 检视工件');

    await openInspector(page, filename);
    const memo = page.locator('textarea[placeholder*="技术特性"]');
    await memo.fill('E2E 自动验收备忘');
    await memo.blur();
    const tagInput = page.locator('input[placeholder*="添加标签"]');
    await tagInput.fill('状态:E2E精选');
    await tagInput.press('Enter');
    await expect(page.getByText('e2e精选', { exact: true }).last()).toBeVisible();

    await expect
      .poll(async () => (await readOpfsFile(page, filename)).includes('E2E 自动验收备忘'))
      .toBe(true);

    await page.reload();
    await openInspector(page, filename);
    await expect(page.locator('textarea[placeholder*="技术特性"]')).toHaveValue('E2E 自动验收备忘');
    await expect(page.getByText('e2e精选', { exact: true }).last()).toBeVisible();
  });

  test('重命名与删除：物理文件、卡片与沙箱目录同步更新', async ({ page }) => {
    await page.goto('/');
    const oldFilename = await createArtifact(page, 'E2E 重命名源');

    await openInspector(page, oldFilename);
    const drawer = page.locator('aside[aria-label="工件档案信息栏"]');
    const nameInput = drawer.locator('input[type="text"]').first();
    await nameInput.fill('E2E 重命名目标');
    await nameInput.blur();

    const newFilename = 'E2E 重命名目标.html';
    await expect(artifactCard(page, newFilename)).toBeVisible();
    await expect(artifactCard(page, oldFilename)).toHaveCount(0);

    await page.reload();
    await expect(artifactCard(page, newFilename)).toBeVisible();
    await expect(artifactCard(page, oldFilename)).toHaveCount(0);

    await openInspector(page, newFilename);
    const reopenedDrawer = page.locator('aside[aria-label="工件档案信息栏"]');
    await expect(reopenedDrawer).toBeVisible();
    page.once('dialog', (dialog) => dialog.accept());
    await reopenedDrawer.getByRole('button', { name: '删除' }).click({ force: true });

    await expect(artifactCard(page, newFilename)).toHaveCount(0);
    await expect
      .poll(async () =>
        page.evaluate(async (filename) => {
          const root = await (
            navigator as unknown as { storage: StorageManager }
          ).storage.getDirectory();
          try {
            await root.getFileHandle(filename);
            return true;
          } catch {
            return false;
          }
        }, newFilename),
      )
      .toBe(false);
  });

  test('暗房：仅元数据补丁推进到 REV:2，并可回溯到 REV:1 生成 REV:3', async ({ page }) => {
    await page.goto('/');
    const filename = await createArtifact(page, 'E2E 暗房工件');
    const card = artifactCard(page, filename);

    await card.getByTitle('进入镜像暗房工作台').click();
    await expect(page.getByText('REV:1', { exact: true }).first()).toBeVisible();

    const patch = `\`\`\`act
commit
\`\`\`
\`\`\`
E2E 仅更新元数据
\`\`\`
\`\`\`act
set_description
\`\`\`
\`\`\`
E2E 只改描述，不碰源码
\`\`\`
`;
    await page.locator('textarea[placeholder*="粘贴大模型生成的指令块"]').fill(patch);
    await page.getByRole('button', { name: /解析并预演指令/ }).click();
    await page.getByRole('button', { name: /确认应用并提交 \(REV:2\)/ }).click();

    await expect(page.getByText('REV:2', { exact: true }).first()).toBeVisible();
    await waitForArtifactRevision(page, filename, 2);

    await page.getByRole('button', { name: '版本历史' }).click();
    await expect(page.getByText('REV:2', { exact: true }).first()).toBeVisible();
    await page.getByTitle('基于 REV:1 跃迁生成新 Revision').click();

    await expect(page.getByText('REV:3', { exact: true }).first()).toBeVisible();
    await waitForArtifactRevision(page, filename, 3);
    await expect(page.getByText('还原版本').first()).toBeVisible();
  });

  test('画册与导出：手工画册收录工件后可下载自包含 ZIP', async ({ page }) => {
    await page.goto('/');
    await createArtifact(page, 'E2E 画册工件', { tags: '形态:webgl 状态:精选' });

    await page.getByRole('button', { name: '策展画册' }).click();
    await page.getByRole('button', { name: '新建画册' }).click();
    await page.locator('#album-title').fill('E2E 画册');
    await page.getByText('E2E 画册工件', { exact: true }).last().click();
    await page.getByRole('button', { name: '完成并创建画册' }).click();

    await expect(page.getByText('E2E 画册', { exact: true }).first()).toBeVisible();
    await page.getByText('E2E 画册', { exact: true }).first().click();
    await expect(page.getByText('离线 ZIP 导出')).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByTitle('一键打包为自包含离线 ZIP 归档文件').click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();

    const files = unzipSync(new Uint8Array(await readFile(downloadPath as string)));
    const paths = Object.keys(files);
    expect(paths).toContain('E2E 画册/index.html');
    expect(paths).toContain('E2E 画册/album.json');
    expect(paths.some((path) => path.endsWith('/artifacts/E2E 画册工件.html'))).toBe(true);
  });
});

test.describe('自动技术栈标签', () => {
  test('检视器识别：写入独立自动层，不污染 HTML 符印，且可整段清除', async ({ page }) => {
    await page.goto('/');
    const html = `<!DOCTYPE html>
<html><head><title>自动打标 E2E</title>
<script src="https://cdn.tailwindcss.com"></script>
</head><body>
<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
<script>const scene = new THREE.Scene();</script>
</body></html>`;
    const filename = 'auto-tag-e2e.html';
    await writeOpfsFile(page, filename, html);
    await page.reload();

    await expect(artifactCard(page, filename)).toBeVisible();
    await openInspector(page, filename);
    const drawer = page.locator('aside[aria-label="工件档案信息栏"]');

    // 等待抽屉按需载入源码后再触发静态识别
    await page.waitForTimeout(400);
    await drawer.getByRole('button', { name: '识别技术栈' }).click();
    await expect(drawer.getByText('识别到 2 项')).toBeVisible();
    await drawer.getByRole('button', { name: /应用选中/ }).click();

    await expect(drawer.getByText('threejs', { exact: true })).toBeVisible();
    await expect(drawer.getByText('tailwind', { exact: true })).toBeVisible();

    // 自动标签不写入根 HTML 的符印
    const rootHtml = await readOpfsFile(page, filename);
    expect(rootHtml).toContain('<!--@curio');
    expect(rootHtml).not.toContain('autoTags');

    const metaJson = await page.evaluate(async (name) => {
      const root = await (
        navigator as unknown as { storage: StorageManager }
      ).storage.getDirectory();
      const gallery = await root.getDirectoryHandle('.gallery');
      const artifacts = await gallery.getDirectoryHandle('artifacts');
      for await (const entry of (
        artifacts as unknown as {
          values: () => AsyncIterable<FileSystemDirectoryHandle>;
        }
      ).values()) {
        if (entry.kind !== 'directory') continue;
        const handle = await artifacts
          .getDirectoryHandle(entry.name)
          .then((dir) => dir.getFileHandle('meta.json'));
        const text = await (await handle.getFile()).text();
        const parsed = JSON.parse(text);
        if (parsed.filename === name) return text;
      }
      return '';
    }, filename);
    const meta = JSON.parse(metaJson);
    expect(meta.schemaVersion).toBe(3);
    expect(meta.autoTags.records.map((record: { tag: string }) => record.tag)).toEqual(
      expect.arrayContaining(['形态:threejs', '形态:tailwind']),
    );

    // 检索补全：输入 auto: 后只推荐自动标签，并保留限定符前缀
    const search = page.locator('#global-search-input');
    await search.fill('au');
    await expect(page.getByRole('listbox').getByText('auto:', { exact: true })).toBeVisible();
    await search.fill('auto:形态:');
    const qualifierList = page.getByRole('listbox');
    await expect(qualifierList.getByText('threejs', { exact: true })).toBeVisible();
    await qualifierList.getByText('threejs', { exact: true }).click();
    await expect(search).toHaveValue(/auto:形态:threejs/);
    await expect(artifactCard(page, filename)).toBeVisible();
    await search.fill('');

    await drawer.getByRole('button', { name: '全部清除' }).click();
    await expect(drawer.getByText(/暂无自动标签/)).toBeVisible();
    await expect(drawer.getByRole('button', { name: /恢复 \(2\)/ })).toBeVisible();
  });
});

test('批量回填：先预览再应用，并支持撤销', async ({ page }) => {
  await page.goto('/');
  const filename = 'batch-auto-tag-e2e.html';
  const html = `<!DOCTYPE html><html><head><title>批量打标</title></head><body>
<script src="https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js" type="module"></script>
<script type="module">import * as THREE from 'three'; new THREE.Scene();</script>
</body></html>`;
  await writeOpfsFile(page, filename, html);
  await page.reload();
  await expect(artifactCard(page, filename)).toBeVisible();

  await page.getByRole('button', { name: '自动识别', exact: true }).click();
  await expect(page.getByText('批量自动识别技术栈')).toBeVisible();
  await expect(page.getByRole('button', { name: /应用选中 \(1\)/ })).toBeEnabled();
  await page.getByRole('button', { name: /应用选中 \(1\)/ }).click();
  await expect(page.getByRole('button', { name: '撤销本次应用' })).toBeVisible();

  const readMeta = async () =>
    page.evaluate(async (name) => {
      const root = await (
        navigator as unknown as { storage: StorageManager }
      ).storage.getDirectory();
      const gallery = await root.getDirectoryHandle('.gallery');
      const artifacts = await gallery.getDirectoryHandle('artifacts');
      for await (const entry of (
        artifacts as unknown as {
          values: () => AsyncIterable<FileSystemDirectoryHandle>;
        }
      ).values()) {
        if (entry.kind !== 'directory') continue;
        const dir = await artifacts.getDirectoryHandle(entry.name);
        const handle = await dir.getFileHandle('meta.json');
        const parsed = JSON.parse(await (await handle.getFile()).text());
        if (parsed.filename === name) return parsed;
      }
      return null;
    }, filename);

  await expect
    .poll(async () => (await readMeta())?.autoTags?.records?.length ?? 0)
    .toBeGreaterThan(0);

  await page.getByRole('button', { name: '撤销本次应用' }).click();
  await expect.poll(async () => (await readMeta())?.autoTags?.records?.length ?? 0).toBe(0);
});
