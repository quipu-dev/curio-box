import type { ArtifactBundleMeta, AutoTagRecord, AutoTagState } from '@/types';
import { RULE_SET_VERSION } from './stack-rules';
import { type StackTagHit, hashSource } from './stack-tagger';

/** 单件工件最多落盘的自动标签数，避免自动层盖过手动标签。 */
export const MAX_AUTO_TAGS = 8;

export function normalizeTagKey(tag: string): string {
  return tag.trim().toLowerCase();
}

export function createEmptyAutoTagState(): AutoTagState {
  return {
    generatedAt: new Date().toISOString(),
    ruleSetVersion: RULE_SET_VERSION,
    contentHash: '',
    records: [],
    dismissed: [],
  };
}

export function getAutoTagRecords(meta: ArtifactBundleMeta): AutoTagRecord[] {
  return meta.autoTags?.records ?? [];
}

export function getAutoTags(meta: ArtifactBundleMeta): string[] {
  return getAutoTagRecords(meta).map((record) => record.tag);
}

export function getEffectiveTags(meta: ArtifactBundleMeta): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of [...meta.tags, ...getAutoTags(meta)]) {
    const key = normalizeTagKey(tag);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

export function getTagSource(meta: ArtifactBundleMeta, tag: string): 'manual' | 'auto' | undefined {
  const key = normalizeTagKey(tag);
  if (meta.tags.some((item) => normalizeTagKey(item) === key)) return 'manual';
  if (getAutoTags(meta).some((item) => normalizeTagKey(item) === key)) return 'auto';
  return undefined;
}

function toRecord(hit: StackTagHit): AutoTagRecord {
  return {
    tag: hit.tag,
    ruleId: hit.ruleId,
    label: hit.label,
    category: hit.category,
    score: hit.score,
    confidence: hit.confidence,
    version: hit.version,
    evidence: hit.evidence,
  };
}

function capRecords(records: AutoTagRecord[]): AutoTagRecord[] {
  return [...records].sort((a, b) => b.score - a.score).slice(0, MAX_AUTO_TAGS);
}

function dedupeRecords(records: AutoTagRecord[]): AutoTagRecord[] {
  const seenByTag = new Set<string>();
  const seenByRule = new Set<string>();
  const result: AutoTagRecord[] = [];
  for (const record of records) {
    const tagKey = normalizeTagKey(record.tag);
    if (!tagKey || seenByTag.has(tagKey) || seenByRule.has(record.ruleId)) continue;
    seenByTag.add(tagKey);
    seenByRule.add(record.ruleId);
    result.push(record);
  }
  return result;
}

/**
 * 把一次识别的命中合并进工件的自动层：
 * - 手动已有的标签不重复添加（手动优先）；
 * - 用户忽略过的 ruleId 不复活；
 * - 同标签、同规则去重，并按上限截断。
 */
export function mergeAutoTags(
  meta: ArtifactBundleMeta,
  hits: StackTagHit[],
  options: { ruleSetVersion?: number; contentHash?: string; generatedAt?: string } = {},
): AutoTagState {
  const dismissed = new Set(meta.autoTags?.dismissed ?? []);
  const manualKeys = new Set(meta.tags.map(normalizeTagKey));

  const records = hits
    .filter((hit) => !dismissed.has(hit.ruleId))
    .filter((hit) => !manualKeys.has(normalizeTagKey(hit.tag)))
    .map(toRecord);

  return {
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    ruleSetVersion: options.ruleSetVersion ?? RULE_SET_VERSION,
    contentHash: options.contentHash ?? '',
    records: capRecords(dedupeRecords(records)),
    dismissed: [...dismissed],
  };
}

/** 只替换记录，保留忽略列表；用于预览后“应用选中”。 */
export function replaceAutoTagRecords(
  meta: ArtifactBundleMeta,
  hits: StackTagHit[],
  options: { ruleSetVersion?: number; contentHash?: string; generatedAt?: string } = {},
): AutoTagState {
  return mergeAutoTags(meta, hits, options);
}

export function dismissAutoTag(meta: ArtifactBundleMeta, ruleId: string): AutoTagState {
  const current = meta.autoTags ?? createEmptyAutoTagState();
  const dismissed = new Set(current.dismissed);
  dismissed.add(ruleId);
  return {
    ...current,
    records: current.records.filter((record) => record.ruleId !== ruleId),
    dismissed: [...dismissed],
  };
}

/**
 * 全部清除 = 清空记录并把当前规则加入忽略列表。
 * 这样下一次重扫不会把用户刚清掉的标签又加回来。
 */
export function clearAutoTags(meta: ArtifactBundleMeta): AutoTagState {
  const current = meta.autoTags ?? createEmptyAutoTagState();
  const dismissed = new Set(current.dismissed);
  for (const record of current.records) dismissed.add(record.ruleId);
  return {
    ...current,
    records: [],
    dismissed: [...dismissed],
  };
}

/** 清空忽略列表；调用方随后重扫。 */
export function restoreAutoTags(meta: ArtifactBundleMeta): AutoTagState {
  const current = meta.autoTags ?? createEmptyAutoTagState();
  return { ...current, dismissed: [] };
}

/** 自动标签转手动：写入 tags，移除自动记录。 */
export function promoteAutoTag(
  meta: ArtifactBundleMeta,
  tag: string,
): { tags: string[]; autoTags: AutoTagState } {
  const key = normalizeTagKey(tag);
  const record = getAutoTagRecords(meta).find((item) => normalizeTagKey(item.tag) === key);
  const tags = meta.tags.some((item) => normalizeTagKey(item) === key)
    ? [...meta.tags]
    : [...meta.tags, tag];
  const current = meta.autoTags ?? createEmptyAutoTagState();
  const records = current.records.filter((item) => normalizeTagKey(item.tag) !== key);
  const dismissed = record
    ? current.dismissed.filter((ruleId) => ruleId !== record.ruleId)
    : current.dismissed;
  return { tags, autoTags: { ...current, records, dismissed } };
}

/** 手动移除标签时，若同一标签也在自动层，则一并忽略，避免“删不掉”。 */
export function reconcileManualRemoval(
  meta: ArtifactBundleMeta,
  removedTags: string[],
): AutoTagState {
  let state = meta.autoTags ?? createEmptyAutoTagState();
  const removedKeys = new Set(removedTags.map(normalizeTagKey));
  const removedRecords = state.records.filter((record) =>
    removedKeys.has(normalizeTagKey(record.tag)),
  );
  for (const record of removedRecords) {
    state = dismissAutoTag({ ...meta, autoTags: state }, record.ruleId);
  }
  return state;
}

export function isAutoTagStale(meta: ArtifactBundleMeta, html: string): boolean {
  const state = meta.autoTags;
  if (!state) return true;
  if (state.ruleSetVersion !== RULE_SET_VERSION) return true;
  return state.contentHash !== hashSource(html);
}
