import type { ArtifactBundleMeta, AutoTagState } from '@/types';
import { describe, expect, it } from 'vitest';
import { RULE_SET_VERSION } from './stack-rules';
import { type StackTagHit, hashSource } from './stack-tagger';
import {
  MAX_AUTO_TAGS,
  clearAutoTags,
  dismissAutoTag,
  getEffectiveTags,
  getTagSource,
  isAutoTagStale,
  mergeAutoTags,
  promoteAutoTag,
  reconcileManualRemoval,
  restoreAutoTags,
} from './tag-provenance';

function makeMeta(overrides: Partial<ArtifactBundleMeta> = {}): ArtifactBundleMeta {
  return {
    schemaVersion: 3,
    id: 'art_test',
    filename: 'test.html',
    name: 'Test',
    tags: ['形态:原生html'],
    currentRevision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    history: [],
    ...overrides,
  };
}

function hit(ruleId: string, tag: string, overrides: Partial<StackTagHit> = {}): StackTagHit {
  return {
    ruleId,
    tag,
    label: ruleId,
    category: '3D',
    score: 4,
    confidence: 'high',
    evidence: ['url: x'],
    defaultSelected: true,
    ...overrides,
  };
}

function state(overrides: Partial<AutoTagState> = {}): AutoTagState {
  return {
    generatedAt: '2026-01-01T00:00:00.000Z',
    ruleSetVersion: RULE_SET_VERSION,
    contentHash: hashSource('<p>hi</p>'),
    records: [],
    dismissed: [],
    ...overrides,
  };
}

describe('getEffectiveTags / getTagSource', () => {
  it('手动优先并按大小写不敏感去重合并', () => {
    const meta = makeMeta({
      tags: ['形态:WebGL'],
      autoTags: state({
        records: [
          {
            tag: '形态:webgl',
            ruleId: 'webgl',
            label: 'WebGL',
            category: '原生',
            score: 4,
            confidence: 'high',
            evidence: [],
          },
          {
            tag: '形态:threejs',
            ruleId: 'three',
            label: 'three.js',
            category: '3D',
            score: 4,
            confidence: 'high',
            evidence: [],
          },
        ],
      }),
    });

    expect(getEffectiveTags(meta)).toEqual(['形态:WebGL', '形态:threejs']);
    expect(getTagSource(meta, '形态:webgl')).toBe('manual');
    expect(getTagSource(meta, '形态:threejs')).toBe('auto');
    expect(getTagSource(meta, '形态:d3')).toBeUndefined();
  });
});

describe('mergeAutoTags', () => {
  it('跳过手动已有标签与已忽略规则', () => {
    const meta = makeMeta({
      tags: ['形态:webgl'],
      autoTags: state({ dismissed: ['tone'] }),
    });
    const merged = mergeAutoTags(meta, [
      hit('webgl', '形态:webgl'),
      hit('tone', '形态:tone'),
      hit('three', '形态:threejs'),
    ]);

    expect(merged.records.map((record) => record.tag)).toEqual(['形态:threejs']);
    expect(merged.dismissed).toEqual(['tone']);
  });

  it('同标签/同规则去重，并按分数截断到上限', () => {
    const hits = Array.from({ length: MAX_AUTO_TAGS + 4 }, (_, index) =>
      hit(`rule-${index}`, `形态:lib-${index}`, { score: index }),
    );
    const merged = mergeAutoTags(makeMeta(), hits);
    expect(merged.records).toHaveLength(MAX_AUTO_TAGS);
    expect(merged.records.map((record) => record.score)).toEqual(
      [...merged.records.map((record) => record.score)].sort((a, b) => b - a),
    );

    const deduped = mergeAutoTags(makeMeta(), [
      hit('three', '形态:threejs'),
      hit('three', '形态:threejs'),
    ]);
    expect(deduped.records).toHaveLength(1);
  });
});

describe('忽略与清除', () => {
  it('dismiss 删除记录并记录 ruleId', () => {
    const meta = makeMeta({
      autoTags: state({
        records: [
          {
            tag: '形态:threejs',
            ruleId: 'three',
            label: 'three.js',
            category: '3D',
            score: 4,
            confidence: 'high',
            evidence: [],
          },
        ],
      }),
    });
    const next = dismissAutoTag(meta, 'three');
    expect(next.records).toEqual([]);
    expect(next.dismissed).toContain('three');
  });

  it('全部清除会把当前所有规则加入忽略列表', () => {
    const meta = makeMeta({
      autoTags: state({
        records: [
          {
            tag: '形态:threejs',
            ruleId: 'three',
            label: 'three.js',
            category: '3D',
            score: 4,
            confidence: 'high',
            evidence: [],
          },
          {
            tag: '形态:tone',
            ruleId: 'tone',
            label: 'Tone.js',
            category: '音频',
            score: 4,
            confidence: 'high',
            evidence: [],
          },
        ],
        dismissed: ['d3'],
      }),
    });
    const next = clearAutoTags(meta);
    expect(next.records).toEqual([]);
    expect(new Set(next.dismissed)).toEqual(new Set(['d3', 'three', 'tone']));
  });

  it('restore 清空忽略列表但保留记录', () => {
    const meta = makeMeta({ autoTags: state({ dismissed: ['three'] }) });
    expect(restoreAutoTags(meta).dismissed).toEqual([]);
  });

  it('手动移除与自动同名的标签时，自动侧也被忽略', () => {
    const meta = makeMeta({
      tags: ['形态:threejs'],
      autoTags: state({
        records: [
          {
            tag: '形态:threejs',
            ruleId: 'three',
            label: 'three.js',
            category: '3D',
            score: 4,
            confidence: 'high',
            evidence: [],
          },
        ],
      }),
    });
    const next = reconcileManualRemoval(meta, ['形态:threejs']);
    expect(next.records).toEqual([]);
    expect(next.dismissed).toContain('three');
  });
});

describe('promoteAutoTag', () => {
  it('把自动标签提升为手动并移除自动记录', () => {
    const meta = makeMeta({
      autoTags: state({
        records: [
          {
            tag: '形态:threejs',
            ruleId: 'three',
            label: 'three.js',
            category: '3D',
            score: 4,
            confidence: 'high',
            evidence: [],
          },
        ],
      }),
    });
    const promoted = promoteAutoTag(meta, '形态:threejs');
    expect(promoted.tags).toContain('形态:threejs');
    expect(promoted.autoTags.records).toEqual([]);
  });
});

describe('isAutoTagStale', () => {
  it('缺失、规则版本变化或源码变化都算过期', () => {
    const html = '<p>hi</p>';
    expect(isAutoTagStale(makeMeta(), html)).toBe(true);
    expect(isAutoTagStale(makeMeta({ autoTags: state() }), html)).toBe(false);
    expect(
      isAutoTagStale(makeMeta({ autoTags: state({ ruleSetVersion: RULE_SET_VERSION + 1 }) }), html),
    ).toBe(true);
    expect(isAutoTagStale(makeMeta({ autoTags: state({ contentHash: 'deadbeef' }) }), html)).toBe(
      true,
    );
  });
});
