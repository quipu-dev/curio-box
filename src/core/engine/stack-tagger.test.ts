import bareImports from '@/test/fixtures/stack/bare-imports.html?raw';
import commentFalsePositive from '@/test/fixtures/stack/comment-false-positive.html?raw';
import plain from '@/test/fixtures/stack/plain.html?raw';
import rawWebgl from '@/test/fixtures/stack/raw-webgl.html?raw';
import tailwindReact from '@/test/fixtures/stack/tailwind-react.html?raw';
import threeImportmap from '@/test/fixtures/stack/three-importmap.html?raw';
import { describe, expect, it } from 'vitest';
import { RULE_SET_VERSION, STACK_RULES, UNMAPPED_RULE_IDS } from './stack-rules';
import { analyseHtml, hashSource, stripHtmlComments } from './stack-tagger';

function ruleIds(html: string): string[] {
  return analyseHtml(html).hits.map((hit) => hit.ruleId);
}

describe('analyseHtml - 调研回归样本', () => {
  it('importmap + three/addons：识别 three，版本取自 URL，不产出 addons 标签', () => {
    const analysis = analyseHtml(threeImportmap);
    const three = analysis.hits.find((hit) => hit.ruleId === 'three');
    expect(three?.tag).toBe('形态:threejs');
    expect(three?.version).toBe('0.187.0');
    expect(analysis.delivery).toContain('importmap');
    expect(analysis.cdn).toContain('cdn.jsdelivr.net');
    expect(analysis.hits.map((hit) => hit.ruleId)).not.toContain('three-addons');
  });

  it('Tailwind CDN + UMD React + Babel Standalone', () => {
    expect(new Set(ruleIds(tailwindReact))).toEqual(new Set(['tailwind', 'react', 'babel']));
  });

  it('裸 WebGL + 内联 GLSL', () => {
    expect(new Set(ruleIds(rawWebgl))).toEqual(new Set(['webgl', 'shader']));
  });

  it('裸模块 import 与 importmap 映射同时识别', () => {
    expect(new Set(ruleIds(bareImports))).toEqual(new Set(['d3', 'tone']));
  });

  it('注释里的 CDN 与 API 不产生标签', () => {
    expect(ruleIds(commentFalsePositive)).toEqual([]);
  });

  it('纯静态页面不产生标签', () => {
    expect(ruleIds(plain)).toEqual([]);
  });
});

describe('analyseHtml - 置信度与策展策略', () => {
  it('单条高精度原生特征允许落盘为 low', () => {
    const analysis = analyseHtml('<canvas></canvas><script>ctx.getContext("2d")</script>');
    const canvas = analysis.hits.find((hit) => hit.ruleId === 'canvas2d');
    expect(canvas?.confidence).toBe('low');
    expect(canvas?.defaultSelected).toBe(true);
    expect(canvas?.tag).toBe('形态:canvas');
  });

  it('单条普通代码特征不默认采用', () => {
    const analysis = analyseHtml('<script>function setup(){}</script>');
    const p5 = analysis.hits.find((hit) => hit.ruleId === 'p5');
    expect(p5?.confidence).toBe('low');
    expect(p5?.defaultSelected).toBe(false);
  });

  it('svg 不再作为技术栈标签产出，只保留证据', () => {
    const analysis = analyseHtml('<svg><path d="M0 0"/></svg>');
    expect(analysis.hits.map((hit) => hit.ruleId)).not.toContain('svg');
  });

  it('所有落盘标签都使用 形态: 命名空间，且没有未登记的规则', () => {
    expect(UNMAPPED_RULE_IDS).toEqual([]);
    expect(RULE_SET_VERSION).toBeGreaterThan(0);
    for (const rule of STACK_RULES) {
      expect(rule.tag.startsWith('形态:')).toBe(true);
    }
  });

  it('delivery 能区分 inline / classic / esm', () => {
    expect(analyseHtml('<h1>hi</h1>').delivery).toEqual(['inline']);
    expect(analyseHtml('<script src="https://x.test/a.js"></script>').delivery).toContain(
      'classic',
    );
    expect(analyseHtml('<script type="module">import "x";</script>').delivery).toContain('esm');
  });
});

describe('hashSource / stripHtmlComments', () => {
  it('注释不影响源码指纹', () => {
    const a = '<html><body>hi</body></html>';
    const b = '<!-- note --><html><body>hi</body></html>';
    expect(hashSource(a)).toBe(hashSource(b));
    expect(stripHtmlComments(b)).toBe(a);
  });

  it('相同内容指纹稳定，内容变化指纹变化', () => {
    expect(hashSource('<p>a</p>')).toBe(hashSource('<p>a</p>'));
    expect(hashSource('<p>a</p>')).not.toBe(hashSource('<p>b</p>'));
  });
});
