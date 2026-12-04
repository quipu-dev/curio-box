import type { TagConfidence } from '@/types';
import {
  STACK_CATEGORY_ORDER,
  STACK_RULES,
  STACK_RULE_DEFAULTS,
  type StackRule,
} from './stack-rules';

export interface StackTagHit {
  ruleId: string;
  tag: string;
  label: string;
  category: string;
  score: number;
  confidence: TagConfidence;
  version?: string;
  evidence: string[];
  /** 是否默认采用（达到该规则的最低置信度） */
  defaultSelected: boolean;
}

export interface StackAnalysis {
  hits: StackTagHit[];
  cdn: string[];
  delivery: string[];
  deps: string[];
}

interface DependencyScan {
  urls: string[];
  specs: string[];
  meta: { importmap: boolean; esm: boolean; classic: boolean };
}

const DEP_TAG = /<(script|link)\b([^>]*)>/gi;
const ATTR = /\b(?:src|href)\s*=\s*["']([^"']+)["']/i;
const IMPORTMAP = /<script\b[^>]*\btype\s*=\s*["']importmap["'][^>]*>([\s\S]*?)<\/script>/gi;
const IMPORT_SPEC =
  /\b(?:import|export)\s+(?:[^;"']*?\bfrom\s*)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/gi;
const CSS_IMPORT = /@import\s+(?:url\()?["']([^"']+)["']/gi;
const URL_IN_TEXT = /https?:\/\/[^\s"'<>)]+/gi;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;

const CONFIDENCE_RANK: Record<TagConfidence, number> = { low: 0, medium: 1, high: 2 };

export function stripHtmlComments(text: string): string {
  return text.replace(HTML_COMMENT, '');
}

function collectDeps(text: string): DependencyScan {
  const urls: string[] = [];
  const specs: string[] = [];

  DEP_TAG.lastIndex = 0;
  for (const match of text.matchAll(DEP_TAG)) {
    const attrs = match[2] ?? '';
    const attrMatch = ATTR.exec(attrs);
    if (!attrMatch) continue;
    const url = attrMatch[1].trim();
    if (url && !url.startsWith('data:') && !url.startsWith('blob:')) {
      urls.push(url);
    }
  }

  IMPORTMAP.lastIndex = 0;
  for (const match of text.matchAll(IMPORTMAP)) {
    const block = match[1] ?? '';
    let parsed: unknown;
    try {
      parsed = JSON.parse(block);
    } catch {
      URL_IN_TEXT.lastIndex = 0;
      urls.push(...(block.match(URL_IN_TEXT) ?? []));
      continue;
    }

    const walk = (node: unknown) => {
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
      } else if (node && typeof node === 'object') {
        for (const value of Object.values(node)) walk(value);
      } else if (typeof node === 'string' && /^(https?:\/\/|\/\/)/.test(node)) {
        urls.push(node);
      }
    };
    walk(parsed);
  }

  IMPORT_SPEC.lastIndex = 0;
  for (const match of text.matchAll(IMPORT_SPEC)) {
    const spec = match[1] ?? match[2];
    if (!spec) continue;
    if (spec.startsWith('http://') || spec.startsWith('https://') || spec.startsWith('//')) {
      urls.push(spec);
    } else if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('data:')) {
    } else if (spec.startsWith('blob:')) {
    } else {
      specs.push(spec);
    }
  }

  CSS_IMPORT.lastIndex = 0;
  for (const match of text.matchAll(CSS_IMPORT)) {
    if (match[1]) urls.push(match[1]);
  }

  const hasImportmap = /<script\b[^>]*\btype\s*=\s*["']importmap["']/i.test(text);
  const meta = {
    importmap: hasImportmap,
    esm:
      /<script\b[^>]*\btype\s*=\s*["']module["']/i.test(text) ||
      hasImportmap ||
      specs.some((spec) => !spec.startsWith('.') && !spec.startsWith('/')),
    classic: /<script\b(?![^>]*\btype\s*=\s*["']module["'])[^>]*\bsrc\s*=/i.test(text),
  };

  return { urls, specs, meta };
}

function hostOf(url: string): string {
  const match = /^(?:https?:)?\/\/([^/]+)/i.exec(url);
  return match ? match[1].toLowerCase() : '';
}

function pickVersion(urls: string[], patterns: string[] | undefined): string | undefined {
  for (const pattern of patterns ?? []) {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, 'i');
    } catch {
      continue;
    }
    for (const url of urls) {
      const match = regex.exec(url);
      if (match?.[1]) return match[1];
    }
  }
  return undefined;
}

function scoreRule(
  rule: StackRule,
  urls: string[],
  specs: string[],
  code: string,
): StackTagHit | null {
  let score = 0;
  const evidence: string[] = [];
  const matchedUrls: string[] = [];

  const urlHits: string[] = [];
  for (const pattern of rule.urls ?? []) {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, 'i');
    } catch {
      continue;
    }
    for (const url of urls) {
      if (regex.test(url) && !urlHits.includes(url)) urlHits.push(url);
    }
  }
  if (urlHits.length > 0) {
    score += STACK_RULE_DEFAULTS.url_weight;
    matchedUrls.push(...urlHits);
    evidence.push(...urlHits.slice(0, 3).map((url) => `url: ${url}`));
  }

  const importHits: string[] = [];
  for (const pattern of rule.imports ?? []) {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, 'i');
    } catch {
      continue;
    }
    for (const spec of specs) {
      if (regex.test(spec) && !importHits.includes(spec)) importHits.push(spec);
    }
  }
  if (importHits.length > 0) {
    score += STACK_RULE_DEFAULTS.import_weight;
    evidence.push(...importHits.slice(0, 3).map((spec) => `import: ${spec}`));
  }

  for (const pattern of rule.code ?? []) {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, 'i');
    } catch {
      continue;
    }
    if (regex.test(code)) {
      score += STACK_RULE_DEFAULTS.code_weight;
      evidence.push(`code: ${pattern}`);
    }
  }

  for (const pattern of rule.weak ?? []) {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, 'i');
    } catch {
      continue;
    }
    if (regex.test(code)) {
      score += STACK_RULE_DEFAULTS.weak_weight;
      evidence.push(`weak: ${pattern}`);
    }
  }

  if (score < STACK_RULE_DEFAULTS.threshold) return null;

  const hasUrlOrImport = evidence.some(
    (item) => item.startsWith('url:') || item.startsWith('import:'),
  );
  const confidence: TagConfidence = hasUrlOrImport ? 'high' : score >= 4 ? 'medium' : 'low';

  return {
    ruleId: rule.id,
    tag: rule.tag,
    label: rule.label,
    category: rule.category,
    score,
    confidence,
    version: pickVersion(matchedUrls.length > 0 ? matchedUrls : urls, rule.versions),
    evidence: evidence.slice(0, 6),
    defaultSelected: CONFIDENCE_RANK[confidence] >= CONFIDENCE_RANK[rule.minConfidence],
  };
}

function sortHits(hits: StackTagHit[]): StackTagHit[] {
  const categoryIndex = (category: string) => {
    const index = STACK_CATEGORY_ORDER.indexOf(category);
    return index === -1 ? 99 : index;
  };
  return [...hits].sort((a, b) => {
    const categoryDelta = categoryIndex(a.category) - categoryIndex(b.category);
    if (categoryDelta !== 0) return categoryDelta;
    if (b.score !== a.score) return b.score - a.score;
    return a.label.localeCompare(b.label);
  });
}

/**
 * 静态分析一段 HTML，返回技术栈标签候选。
 * 纯函数、不执行页面；注释在匹配前剥离。
 */
export function analyseHtml(html: string): StackAnalysis {
  const code = stripHtmlComments(html);
  const { urls, specs, meta } = collectDeps(code);

  const hits: StackTagHit[] = [];
  for (const rule of STACK_RULES) {
    if (!rule.emit) continue;
    const hit = scoreRule(rule, urls, specs, code);
    if (hit) hits.push(hit);
  }

  const cdn: string[] = [];
  for (const url of urls) {
    const host = hostOf(url);
    if (host && !cdn.includes(host)) cdn.push(host);
  }

  return {
    hits: sortHits(hits),
    cdn,
    delivery:
      (['importmap', 'esm', 'classic'] as const).filter((key) => meta[key]).length > 0
        ? (['importmap', 'esm', 'classic'] as const).filter((key) => meta[key])
        : ['inline'],
    deps: urls,
  };
}

/** FNV-1a 32 位指纹，用于判断自动标签是否与当前源码一致。 */
export function hashSource(html: string): string {
  const text = stripHtmlComments(html);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
