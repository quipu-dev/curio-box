import { makeArtifact } from '@/test/fixtures';
import {
  getArtifactDayKey,
  getArtifactFirstLetterKey,
  getArtifactRatingKey,
} from '@/utils/grouping';
import { describe, expect, it } from 'vitest';

describe('getArtifactFirstLetterKey', () => {
  it('数字与英文字母进入独立桶，英文统一大写', () => {
    expect(getArtifactFirstLetterKey('2025 流体')).toBe('2');
    expect(getArtifactFirstLetterKey('canvas')).toBe('C');
    expect(getArtifactFirstLetterKey('  WebGL')).toBe('W');
  });

  it('汉字取拼音首字母并大写', () => {
    expect(getArtifactFirstLetterKey('流体仿真')).toBe('L');
    expect(getArtifactFirstLetterKey('粒子系统')).toBe('L');
    expect(getArtifactFirstLetterKey('暗房')).toBe('A');
  });

  it('空格、空串与符号统一进入 # 桶', () => {
    expect(getArtifactFirstLetterKey('')).toBe('#');
    expect(getArtifactFirstLetterKey('   ')).toBe('#');
    expect(getArtifactFirstLetterKey('🎨 艺术')).toBe('#');
    expect(getArtifactFirstLetterKey('_private')).toBe('#');
  });
});

describe('getArtifactDayKey', () => {
  it('默认按 createdAt 精确到日；useUpdatedAt 时按 updatedAt', () => {
    const artifact = makeArtifact({
      createdAt: '2025-02-28T12:00:00.000Z',
      updatedAt: '2025-03-01T12:00:00.000Z',
    });

    expect(getArtifactDayKey(artifact)).toBe('2025-02-28');
    expect(getArtifactDayKey(artifact, true)).toBe('2025-03-01');
  });

  it('非法日期稳定回退为「更早归档」', () => {
    const artifact = makeArtifact({ createdAt: 'not-a-date' });
    expect(getArtifactDayKey(artifact)).toBe('更早归档');
  });
});

describe('getArtifactRatingKey', () => {
  it('未评分与 1-5 星分别得到稳定分组 key', () => {
    expect(getArtifactRatingKey(undefined)).toBe('未评分工件');
    expect(getArtifactRatingKey(0)).toBe('未评分工件');
    expect(getArtifactRatingKey(5)).toBe('5 星精选');
  });
});
