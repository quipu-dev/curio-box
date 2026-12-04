import type { TagConfidence } from '@/types';
import rawRules from './stack-rules.json';

export interface RawStackRule {
  id: string;
  label?: string;
  category?: string;
  urls?: string[];
  imports?: string[];
  code?: string[];
  weak?: string[];
  versions?: string[];
  note?: string;
}

export interface StackRule extends RawStackRule {
  label: string;
  category: string;
  tag: string;
  /** 是否允许进入自动标签层；false 表示只作为证据，不产出标签。 */
  emit: boolean;
  /** 落盘所需的最低置信度。高精度原生特征可下探到 low。 */
  minConfidence: TagConfidence;
}

interface RulePolicy {
  tag: string;
  emit?: boolean;
  minConfidence?: TagConfidence;
}

/**
 * 规则集的语义版本。规则数据或策展表发生实质变化时递增，
 * 用于判断已有自动标签是否过期。
 */
export const RULE_SET_VERSION = 1;

/**
 * 规则 id → 标签的策展表。
 *
 * 这里是“哪些规则值得成为标签”的唯一事实来源：
 * - 不在此表、或 emit: false 的规则只保留证据，不产出标签；
 * - 泛化特征（svg / fetch / worker 等）故意不 emit，避免噪声盖过手动标签；
 * - 原生渲染特征（canvas/webgl/webaudio/glsl）允许单条代码特征落盘。
 */
const RULE_POLICY: Record<string, RulePolicy> = {
  three: { tag: '形态:threejs' },
  'three-addons': { tag: '形态:threejs', emit: false },
  p5: { tag: '形态:p5' },
  babylon: { tag: '形态:babylon' },
  phaser: { tag: '形态:phaser' },
  aframe: { tag: '形态:aframe' },
  regl: { tag: '形态:regl' },

  leaflet: { tag: '形态:leaflet' },
  mapbox: { tag: '形态:mapbox' },
  deckgl: { tag: '形态:deckgl' },

  d3: { tag: '形态:d3' },
  chartjs: { tag: '形态:chartjs' },
  echarts: { tag: '形态:echarts' },
  plotly: { tag: '形态:plotly' },
  vega: { tag: '形态:vega' },
  cytoscape: { tag: '形态:cytoscape' },
  mermaid: { tag: '形态:mermaid' },
  visnetwork: { tag: '形态:visnetwork' },
  konva: { tag: '形态:konva' },
  fabric: { tag: '形态:fabric' },
  panzoom: { tag: '形态:panzoom', emit: false },

  tone: { tag: '形态:tone' },
  howler: { tag: '形态:howler' },
  wavesurfer: { tag: '形态:wavesurfer' },
  vexflow: { tag: '形态:vexflow' },
  abcjs: { tag: '形态:abcjs', emit: false },

  katex: { tag: '形态:katex' },
  mathjax: { tag: '形态:mathjax' },
  mathjs: { tag: '形态:mathjs' },

  tailwind: { tag: '形态:tailwind' },
  bootstrap: { tag: '形态:bootstrap' },
  react: { tag: '形态:react' },
  babel: { tag: '形态:babel' },
  vue: { tag: '形态:vue' },
  svelte: { tag: '形态:svelte' },
  alpine: { tag: '形态:alpine' },
  htmx: { tag: '形态:htmx' },
  jquery: { tag: '形态:jquery' },
  lucide: { tag: '形态:lucide' },
  fontawesome: { tag: '形态:fontawesome' },

  gsap: { tag: '形态:gsap' },
  anime: { tag: '形态:anime' },
  lenis: { tag: '形态:lenis', emit: false },

  lodash: { tag: '形态:lodash' },
  papaparse: { tag: '形态:papaparse', emit: false },
  xlsx: { tag: '形态:xlsx', emit: false },
  jszip: { tag: '形态:jszip', emit: false },
  pdfjs: { tag: '形态:pdfjs' },
  marked: { tag: '形态:marked', emit: false },
  prism: { tag: '形态:prism' },
  codemirror: { tag: '形态:codemirror' },
  monaco: { tag: '形态:monaco' },
  socketio: { tag: '形态:socketio' },
  'fetch-api': { tag: '形态:fetch', emit: false },
  axios: { tag: '形态:axios', emit: false },
  tensorflow: { tag: '形态:tensorflow' },
  statsjs: { tag: '形态:statsjs', emit: false },
  gui: { tag: '形态:lil-gui', emit: false },

  canvas2d: { tag: '形态:canvas', minConfidence: 'low' },
  webgl: { tag: '形态:webgl', minConfidence: 'low' },
  webgpu: { tag: '形态:webgpu' },
  webaudio: { tag: '形态:webaudio', minConfidence: 'low' },
  shader: { tag: '形态:glsl', minConfidence: 'low' },
  svg: { tag: '形态:svg', emit: false },
  css3d: { tag: '形态:css3d' },
  'web-worker': { tag: '形态:web-worker', emit: false },
  'offscreen-canvas': { tag: '形态:offscreen-canvas', emit: false },
  'web-components': { tag: '形态:web-components', emit: false },
};

export interface StackRuleDefaults {
  threshold: number;
  url_weight: number;
  import_weight: number;
  code_weight: number;
  weak_weight: number;
}

const raw = rawRules as unknown as {
  version: number;
  defaults: StackRuleDefaults;
  tags: RawStackRule[];
};

const FALLBACK_DEFAULTS: StackRuleDefaults = {
  threshold: 2,
  url_weight: 4,
  import_weight: 4,
  code_weight: 2,
  weak_weight: 1,
};

export const STACK_RULE_DEFAULTS: StackRuleDefaults = {
  ...FALLBACK_DEFAULTS,
  ...raw.defaults,
};

export const STACK_RULES: StackRule[] = raw.tags.flatMap((rule) => {
  const policy = RULE_POLICY[rule.id];
  if (!policy) return [];
  return [
    {
      ...rule,
      label: rule.label ?? rule.id,
      category: rule.category ?? '',
      tag: policy.tag,
      emit: policy.emit !== false,
      minConfidence: policy.minConfidence ?? 'medium',
    },
  ];
});

/** 未登记策展表的规则 id；用于测试与维护提示，不会产出标签。 */
export const UNMAPPED_RULE_IDS = raw.tags
  .filter((rule) => !RULE_POLICY[rule.id])
  .map((rule) => rule.id);

export const STACK_CATEGORY_ORDER = [
  '3D',
  '地图',
  '图表',
  '音频',
  '数学',
  'UI',
  '动画',
  '工具',
  '原生',
];
