import type {
  AlbumMeta,
  Artifact,
  ArtifactBundleMeta,
  AutoTagState,
  ManualAlbumMeta,
  SmartAlbumMeta,
} from '@/types';

let artifactSequence = 0;

export interface ArtifactOverrides {
  id?: string;
  filename?: string;
  name?: string;
  tags?: string[];
  autoTags?: AutoTagState;
  rating?: number;
  currentRevision?: number;
  createdAt?: string;
  updatedAt?: string;
  description?: string;
  posterBlobUrl?: string;
  sourceCode?: string;
}

export function makeArtifact(overrides: ArtifactOverrides = {}): Artifact {
  artifactSequence += 1;
  const id = overrides.id ?? `art_test_${artifactSequence}`;
  const filename = overrides.filename ?? `artifact-${artifactSequence}.html`;
  const createdAt = overrides.createdAt ?? '2025-02-01T00:00:00.000Z';
  const meta: ArtifactBundleMeta = {
    schemaVersion: 3,
    id,
    filename,
    name: overrides.name ?? filename.replace(/\.html$/, ''),
    tags: overrides.tags ?? ['形态:原生html', '状态:新建'],
    ...(overrides.autoTags ? { autoTags: overrides.autoTags } : {}),
    currentRevision: overrides.currentRevision ?? 1,
    createdAt,
    updatedAt: overrides.updatedAt ?? createdAt,
    description: overrides.description,
    rating: overrides.rating,
    history: [
      {
        revision: overrides.currentRevision ?? 1,
        timestamp: createdAt,
        action: 'genesis',
        message: '初始版本',
      },
    ],
  };
  return {
    meta,
    sourceCode: overrides.sourceCode,
    posterBlobUrl: overrides.posterBlobUrl,
  };
}

function baseAlbum(overrides: Partial<AlbumMeta> = {}) {
  return {
    schemaVersion: 1 as const,
    id: overrides.id ?? `alb_test_${artifactSequence++}`,
    title: overrides.title ?? '测试画册',
    description: overrides.description,
    rating: overrides.rating,
    createdAt: overrides.createdAt ?? '2025-02-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2025-02-01T00:00:00.000Z',
  };
}

export function makeManualAlbum(
  overrides: Partial<Omit<ManualAlbumMeta, 'type'>> = {},
): ManualAlbumMeta {
  return {
    ...baseAlbum(overrides),
    type: 'manual',
    items: overrides.items ?? [],
    customCoverArtifactId: overrides.customCoverArtifactId,
  };
}

export function makeSmartAlbum(
  overrides: Partial<Omit<SmartAlbumMeta, 'type'>> = {},
): SmartAlbumMeta {
  return {
    ...baseAlbum(overrides),
    type: 'smart',
    query: overrides.query ?? '',
    sortBy: overrides.sortBy,
    includeAutoTags: overrides.includeAutoTags,
  };
}
