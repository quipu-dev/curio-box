import { MetaSealEngine } from '@/core/engine/meta-seal';
import { describe, expect, it } from 'vitest';

describe('MetaSealEngine', () => {
  const sampleHtml = `<!DOCTYPE html>
<html>
<head><title>Fluid Demo</title></head>
<body><canvas></canvas></body>
</html>`;

  it('能够向干净 HTML 注入带有标准符印的元数据注释（不含 name 字段）', () => {
    const stamped = MetaSealEngine.inject(sampleHtml, {
      tags: ['形态:webgl', '物理:流体'],
      rating: 5,
      currentRevision: 2,
      description: '性能优秀的流体标本',
    });

    expect(stamped).toContain('<!--@curio');
    expect(stamped).not.toContain('"name"'); // name 确立为物理文件名单一事实来源，不在符印冗余
    expect(stamped).toContain('"revision": 2');
    expect(stamped).toContain('<!DOCTYPE html>');
  });

  it('能从已注入的 HTML 中精确还原提取领域元数据', () => {
    const metaInput = {
      tags: ['领域:数学', '形态:canvas'],
      rating: 4,
      currentRevision: 1,
      description: '递归深度 12',
    };

    const stamped = MetaSealEngine.inject(sampleHtml, metaInput);
    const extracted = MetaSealEngine.extract(stamped);

    expect(extracted).not.toBeNull();
    expect(extracted?.tags).toEqual(metaInput.tags);
    expect(extracted?.rating).toBe(metaInput.rating);
    expect(extracted?.revision).toBe(metaInput.currentRevision);
    expect(extracted?.description).toBe(metaInput.description);
  });

  it('具备更新符印能力：再次注入时自动替换旧符印，杜绝符印双重残留', () => {
    const v1Html = MetaSealEngine.inject(sampleHtml, {
      currentRevision: 1,
      tags: ['状态:新建'],
    });

    const v2Html = MetaSealEngine.inject(v1Html, {
      currentRevision: 2,
      tags: ['状态:精选'],
    });

    const matchCount = (v2Html.match(/<!--@curio/g) || []).length;
    expect(matchCount).toBe(1);

    const extracted = MetaSealEngine.extract(v2Html);
    expect(extracted?.revision).toBe(2);
    expect(extracted?.tags).toEqual(['状态:精选']);
  });

  it('strip 能纯净化剥离头部内嵌符印，还原源码', () => {
    const stamped = MetaSealEngine.inject(sampleHtml, { rating: 5 });
    const stripped = MetaSealEngine.strip(stamped);

    expect(stripped).not.toContain('<!--@curio');
    expect(stripped.startsWith('<!DOCTYPE html>')).toBe(true);
  });

  it('对无符印的普通网页代码执行 extract 时优雅返回 null', () => {
    const extracted = MetaSealEngine.extract(sampleHtml);
    expect(extracted).toBeNull();
  });

  it('兼容 @meta 注释及旧别名字段 (desc, star, rev, 字符串 tags)', () => {
    const legacyHtml = `<!--@meta
{
  "name": "旧版名称已忽略",
  "tags": "形态:svg 状态:精选",
  "star": 5,
  "rev": 3,
  "desc": "旧版描述字段"
}
-->
<div>Hello Legacy</div>`;

    const extracted = MetaSealEngine.extract(legacyHtml);
    expect(extracted).not.toBeNull();
    expect(extracted?.tags).toEqual(['形态:svg', '状态:精选']);
    expect(extracted?.rating).toBe(5);
    expect(extracted?.revision).toBe(3);
    expect(extracted?.description).toBe('旧版描述字段');
  });
});

describe('MetaSealEngine 边界与格式健壮性', () => {
  const sampleHtml = `<!DOCTYPE html>
<html>
<head><title>Edge</title></head>
<body><canvas></canvas></body>
</html>`;

  it('描述中包含 HTML 注释结束符 --> 时仍能完整往返，不截断符印', () => {
    const description = '先验证 A --> B 的状态迁移，再记录 -- 双横线';
    const stamped = MetaSealEngine.inject(sampleHtml, {
      description,
      tags: ['状态:验证中'],
      currentRevision: 3,
    });

    const extracted = MetaSealEngine.extract(stamped);
    expect(extracted?.description).toBe(description);
    expect(extracted?.tags).toEqual(['状态:验证中']);
    expect(extracted?.revision).toBe(3);
    expect((stamped.match(/<!--@curio/g) || []).length).toBe(1);
  });

  it('超长描述不会因为前 4KB 扫描上限而丢失符印', () => {
    const description = `长描述:${'甲'.repeat(5000)}`;
    const stamped = MetaSealEngine.inject(sampleHtml, { description });

    expect(MetaSealEngine.extract(stamped)?.description).toBe(description);
  });

  it('strip 会清除文件中残留的多个符印，inject 后只保留一个权威符印', () => {
    const first = MetaSealEngine.inject(sampleHtml, { currentRevision: 1 });
    const duplicated = `${first}${MetaSealEngine.buildSealBlock({ currentRevision: 2 })}${sampleHtml}`;

    const stripped = MetaSealEngine.strip(duplicated);
    expect(stripped).not.toContain('<!--@curio');
    expect(stripped).toContain('<canvas></canvas>');

    const reInjected = MetaSealEngine.inject(duplicated, { currentRevision: 3 });
    expect((reInjected.match(/<!--@curio/g) || []).length).toBe(1);
    expect(MetaSealEngine.extract(reInjected)?.revision).toBe(3);
  });

  it('空元数据对象也可解析为 {}，而不是误判为无符印', () => {
    const stamped = MetaSealEngine.inject(sampleHtml, {});
    expect(MetaSealEngine.extract(stamped)).toEqual({});
  });
});
