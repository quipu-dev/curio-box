import { type Page, expect } from '@playwright/test';

export async function openComposer(page: Page): Promise<void> {
  await page.getByTitle('展开更多创建模式').click();
  await page.getByRole('button', { name: '新建空白工件' }).click();
  await expect(page.locator('#composer-artifact-name')).toBeVisible();
}

export async function createArtifact(
  page: Page,
  name: string,
  options: { tags?: string; description?: string } = {},
): Promise<string> {
  const filename = `${name}.html`;
  await openComposer(page);
  await page.locator('#composer-artifact-name').fill(name);
  if (options.tags) {
    await page.locator('#composer-tags').fill(options.tags);
  }
  if (options.description) {
    await page.locator('#composer-desc').fill(options.description);
  }
  await page.getByRole('button', { name: '保存', exact: true }).click();

  await expect(page.locator(`[data-artifact-filename="${filename}"]`)).toBeVisible();
  await waitForOpfsFile(page, filename);
  return filename;
}

export function artifactCard(page: Page, filename: string) {
  return page.locator(`[data-artifact-filename="${filename}"]`);
}

export async function openInspector(page: Page, filename: string): Promise<void> {
  // 深链 #/inspect/<filename> 在刷新后会自动恢复抽屉；此时再点卡片会把它切换关闭。
  // 抽屉恢复发生在 OPFS 载入之后，带深链时必须等它出现，不能抢先判定「未打开」。
  const drawer = page.locator('aside[aria-label="工件档案信息栏"]');
  const hash = await page.evaluate(() => window.location.hash);
  if (hash.startsWith('#/inspect/')) {
    await expect(drawer).toBeVisible();
    return;
  }
  if (await drawer.isVisible()) return;
  await artifactCard(page, filename).locator('h3').click();
  await expect(drawer).toBeVisible();
}

export async function waitForOpfsFile(page: Page, path: string): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate(async (targetPath) => {
          const root = await (
            navigator as unknown as { storage: StorageManager }
          ).storage.getDirectory();
          const parts = targetPath.split('/').filter(Boolean);
          let dir = root as FileSystemDirectoryHandle;
          try {
            for (const part of parts.slice(0, -1)) {
              dir = await dir.getDirectoryHandle(part);
            }
            await dir.getFileHandle(parts[parts.length - 1]);
            return true;
          } catch {
            return false;
          }
        }, path),
      { timeout: 10_000 },
    )
    .toBe(true);
}

export async function readOpfsFile(page: Page, path: string): Promise<string> {
  return page.evaluate(async (targetPath) => {
    const root = await (navigator as unknown as { storage: StorageManager }).storage.getDirectory();
    const parts = targetPath.split('/').filter(Boolean);
    let lastError: unknown = null;

    // OPFS 文件可能正处于 createWritable 的 close 阶段，短暂 NotReadableError 是正常的；
    // 测试侧做有限重试，避免把正在落盘当成断言失败。
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        let dir = root as FileSystemDirectoryHandle;
        for (const part of parts.slice(0, -1)) {
          dir = await dir.getDirectoryHandle(part);
        }
        const handle = await dir.getFileHandle(parts[parts.length - 1]);
        const file = await handle.getFile();
        return await file.text();
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    throw lastError;
  }, path);
}

export async function writeOpfsFile(page: Page, path: string, content: string): Promise<void> {
  await page.evaluate(
    async ({ targetPath, payload }) => {
      const root = await (
        navigator as unknown as { storage: StorageManager }
      ).storage.getDirectory();
      const parts = targetPath.split('/').filter(Boolean);
      let dir = root as FileSystemDirectoryHandle;
      for (const part of parts.slice(0, -1)) {
        dir = await dir.getDirectoryHandle(part, { create: true });
      }
      const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
      const writable = await handle.createWritable();
      await writable.write(payload);
      await writable.close();
    },
    { targetPath: path, payload: content },
  );
}

export async function waitForArtifactRevision(
  page: Page,
  filename: string,
  revision: number,
): Promise<void> {
  let artifactId: string | null = null;
  const findArtifactId = () =>
    page.evaluate(async (targetFilename) => {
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
        try {
          const metaHandle = await entry.getFileHandle('meta.json');
          const meta = JSON.parse(await (await metaHandle.getFile()).text());
          if (meta.filename === targetFilename) return entry.name;
        } catch {}
      }
      return null;
    }, filename);

  await expect
    .poll(async () => {
      artifactId = await findArtifactId();
      return artifactId;
    })
    .not.toBeNull();

  await expect
    .poll(
      async () =>
        page.evaluate(
          async (id) => {
            const root = await (
              navigator as unknown as { storage: StorageManager }
            ).storage.getDirectory();
            try {
              const gallery = await root.getDirectoryHandle('.gallery');
              const artifacts = await gallery.getDirectoryHandle('artifacts');
              const bundle = await artifacts.getDirectoryHandle(id);
              const metaHandle = await bundle.getFileHandle('meta.json');
              const meta = JSON.parse(await (await metaHandle.getFile()).text());
              return meta.currentRevision as number;
            } catch {
              return 0;
            }
          },
          artifactId as unknown as string,
        ),
      { timeout: 10_000 },
    )
    .toBe(revision);
}
