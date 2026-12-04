import { TagQueryEngine } from '@/core/engine/tag-engine';
import { describe, expect, it } from 'vitest';

describe('TagQueryEngine', () => {
  describe('parseTag', () => {
    it('正确解析包含命名空间的结构化标签', () => {
      const tag = TagQueryEngine.parseTag('形态:webgl');
      expect(tag.namespace).toBe('形态');
      expect(tag.value).toBe('webgl');
      expect(tag.raw).toBe('形态:webgl');
    });

    it('正确解析无命名空间的扁平标签', () => {
      const tag = TagQueryEngine.parseTag('精选标本');
      expect(tag.namespace).toBeUndefined();
      expect(tag.value).toBe('精选标本');
    });
  });

  describe('match 复合检索与断言', () => {
    const artifactTags = ['形态:webgl', '物理:流体', '领域:图形学', '状态:精选'];
    const context = { rating: 5, currentRevision: 3, hasPoster: true };

    it('支持标准 AND 多词匹配', () => {
      expect(TagQueryEngine.match(artifactTags, '形态:webgl 物理:流体', context)).toBe(true);
      expect(TagQueryEngine.match(artifactTags, '形态:webgl 物理:引力', context)).toBe(false);
    });

    it('支持负向排除 (-tag)', () => {
      expect(TagQueryEngine.match(artifactTags, '形态:webgl -物理:粒子', context)).toBe(true);
      expect(TagQueryEngine.match(artifactTags, '形态:webgl -状态:精选', context)).toBe(false);
    });

    it('支持 Glob 通配符模糊匹配 (* 与 ?)', () => {
      expect(TagQueryEngine.match(artifactTags, '形态:web*', context)).toBe(true);
      expect(TagQueryEngine.match(artifactTags, '形态:ca?vas', context)).toBe(false);
    });

    it('支持 OR 联合管道表达式 (|)', () => {
      expect(TagQueryEngine.match(artifactTags, '形态:canvas|webgl', context)).toBe(true);
      expect(TagQueryEngine.match(artifactTags, '形态:svg|canvas', context)).toBe(false);
    });

    it('支持评分属性谓词 (rating / star / 星级)', () => {
      expect(TagQueryEngine.match(artifactTags, 'rating:>=4', context)).toBe(true);
      expect(TagQueryEngine.match(artifactTags, 'rating:5', context)).toBe(true);
      expect(TagQueryEngine.match(artifactTags, 'star:<3', context)).toBe(false);
    });

    it('支持版本属性谓词 (rev / revision / 版本)', () => {
      expect(TagQueryEngine.match(artifactTags, 'rev:>1', context)).toBe(true);
      expect(TagQueryEngine.match(artifactTags, 'rev:1..5', context)).toBe(true);
      expect(TagQueryEngine.match(artifactTags, 'rev:1', context)).toBe(false);
    });

    it('支持封面存在性谓词 (has:poster / -has:poster)', () => {
      expect(TagQueryEngine.match(artifactTags, 'has:poster', context)).toBe(true);
      expect(TagQueryEngine.match(artifactTags, '-has:poster', context)).toBe(false);
    });

    it('支持 auto:/manual: 来源限定符', () => {
      const tags = ['形态:webgl', '形态:threejs'];
      const provenance = {
        manualTags: ['形态:webgl'],
        autoTags: ['形态:threejs'],
      };

      expect(TagQueryEngine.match(tags, 'auto:形态:threejs', provenance)).toBe(true);
      expect(TagQueryEngine.match(tags, 'auto:形态:webgl', provenance)).toBe(false);
      expect(TagQueryEngine.match(tags, 'manual:形态:webgl', provenance)).toBe(true);
      expect(TagQueryEngine.match(tags, 'manual:形态:threejs', provenance)).toBe(false);
      expect(TagQueryEngine.match(tags, 'auto:*', provenance)).toBe(true);
      expect(TagQueryEngine.match(tags, '-auto:*', provenance)).toBe(false);
      expect(TagQueryEngine.match(['形态:webgl'], '-auto:*', { manualTags: ['形态:webgl'] })).toBe(
        true,
      );
      expect(TagQueryEngine.match(tags, '自动:形态:threejs', provenance)).toBe(true);
      expect(TagQueryEngine.match(tags, '手动:形态:webgl', provenance)).toBe(true);
    });

    it('来源限定符可与 OR / Glob 组合', () => {
      const tags = ['形态:canvas', '形态:webgl'];
      const provenance = { manualTags: ['形态:canvas'], autoTags: ['形态:webgl'] };
      expect(TagQueryEngine.match(tags, 'auto:形态:webgl|canvas', provenance)).toBe(true);
      expect(TagQueryEngine.match(tags, 'manual:形态:webgl|canvas', provenance)).toBe(true);
      expect(TagQueryEngine.match(tags, 'auto:形态:svg|canvas', provenance)).toBe(false);
    });
  });

  describe('extractCursorToken', () => {
    it('精准识别光标所在位置的 token 以及管道符后的子查询', () => {
      const fullText = '形态:webgl|can 物理:流体';
      // "形态:webgl|can" 长度为 12，光标置于其末尾
      const tokenInfo = TagQueryEngine.extractCursorToken(fullText, 12);

      expect(tokenInfo.hasColon).toBe(true);
      expect(tokenInfo.namespace).toBe('形态');
      expect(tokenInfo.subQuery).toBe('can');
    });
  });

  describe('getSuggestions', () => {
    const allTags = ['形态:webgl', '形态:canvas', '物理:流体', '物理:引力'];

    it('输入命名空间冒号后，只推荐该命名空间下的具体值', () => {
      const tokenInfo = TagQueryEngine.extractCursorToken('形态:', 3);
      const suggestions = TagQueryEngine.getSuggestions(allTags, tokenInfo);

      const displayTexts = suggestions.map((s) => s.displayText);
      expect(displayTexts).toContain('webgl');
      expect(displayTexts).toContain('canvas');
      expect(displayTexts).not.toContain('流体');
    });

    it('识别 auto:/manual: 限定符并保留在补全结果里', () => {
      const autoText = 'auto:形态:th';
      const autoInfo = TagQueryEngine.extractCursorToken(autoText, autoText.length, {
        allowSourceQualifiers: true,
      });
      expect(autoInfo.sourcePrefix).toBe('auto:');
      expect(autoInfo.sourceQualifier).toBe('auto');
      expect(autoInfo.namespace).toBe('形态');
      expect(autoInfo.value).toBe('th');

      const autoSuggestions = TagQueryEngine.getSuggestions(['形态:webgl'], autoInfo, {
        allowSourceQualifiers: true,
        autoTags: ['形态:threejs'],
      });
      expect(autoSuggestions.map((item) => item.insertText)).toContain('auto:形态:threejs');
      expect(autoSuggestions.map((item) => item.insertText)).not.toContain('auto:形态:webgl');

      const manualText = 'manual:形态:';
      const manualInfo = TagQueryEngine.extractCursorToken(manualText, manualText.length, {
        allowSourceQualifiers: true,
      });
      const manualSuggestions = TagQueryEngine.getSuggestions(['形态:webgl'], manualInfo, {
        allowSourceQualifiers: true,
        autoTags: ['形态:threejs'],
      });
      expect(manualSuggestions.map((item) => item.insertText)).toContain('manual:形态:webgl');
      expect(manualSuggestions.map((item) => item.insertText)).not.toContain('manual:形态:threejs');
    });

    it('限定符冒号后继续补全命名空间，并支持负向前缀', () => {
      const info = TagQueryEngine.extractCursorToken('auto:', 5, {
        allowSourceQualifiers: true,
      });
      expect(
        TagQueryEngine.getSuggestions(['形态:webgl'], info, {
          allowSourceQualifiers: true,
          autoTags: ['形态:threejs'],
        }).map((item) => item.insertText),
      ).toContain('auto:形态:');

      const negated = TagQueryEngine.extractCursorToken('-auto:形态:', 11, {
        allowSourceQualifiers: true,
      });
      expect(
        TagQueryEngine.getSuggestions(['形态:webgl'], negated, {
          allowSourceQualifiers: true,
          autoTags: ['形态:threejs'],
        }).map((item) => item.insertText),
      ).toContain('-auto:形态:threejs');
    });

    it('未限定来源时合并手动与自动候选，并给出 auto:/manual: 入口', () => {
      const info = TagQueryEngine.extractCursorToken('形态:', 3, {
        allowSourceQualifiers: true,
      });
      const merged = TagQueryEngine.getSuggestions([], info, {
        autoTags: ['形态:threejs'],
        allowSourceQualifiers: true,
      });
      expect(merged.map((item) => item.insertText)).toContain('形态:threejs');

      const empty = TagQueryEngine.extractCursorToken('', 0, { allowSourceQualifiers: true });
      const qualifiers = TagQueryEngine.getSuggestions([], empty, {
        allowSourceQualifiers: true,
      }).map((item) => item.insertText);
      expect(qualifiers).toContain('auto:');
      expect(qualifiers).toContain('manual:');
    });

    it('非检索输入不启用限定符，避免把 auto: 当普通标签候选', () => {
      const info = TagQueryEngine.extractCursorToken('auto:', 5);
      expect(info.sourcePrefix).toBe('');
      expect(info.namespace).toBe('auto');
      expect(TagQueryEngine.getSuggestions([], info).map((item) => item.insertText)).not.toContain(
        'auto:形态:',
      );
    });
  });
});

describe('边界语义', () => {
  const tags = ['形态:WebGL', '状态:精选'];

  it('空白 query 视为不过滤', () => {
    expect(TagQueryEngine.match(tags, '')).toBe(true);
    expect(TagQueryEngine.match(tags, '   ')).toBe(true);
  });

  it('纯负向 query 在标签不存在时通过', () => {
    expect(TagQueryEngine.match(tags, '-物理:流体')).toBe(true);
    expect(TagQueryEngine.match(tags, '-状态:精选')).toBe(false);
  });

  it('标签匹配不区分大小写', () => {
    expect(TagQueryEngine.match(tags, '形态:webgl')).toBe(true);
    expect(TagQueryEngine.match(tags, '形态:WEBGL')).toBe(true);
  });

  it('非法属性谓词按普通标签处理，不会误命中所有工件', () => {
    expect(TagQueryEngine.match(tags, 'rating:abc')).toBe(false);
    expect(TagQueryEngine.match(tags, 'rev:')).toBe(false);
  });

  it('负向 has:poster 与会话上下文一致', () => {
    expect(TagQueryEngine.match(tags, '-has:poster', { hasPoster: false })).toBe(true);
    expect(TagQueryEngine.match(tags, '-has:poster', { hasPoster: true })).toBe(false);
  });
});
