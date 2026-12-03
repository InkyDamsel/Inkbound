import type {
  LegacySmartCollectionRule,
  SmartCollectionMatchMode,
  SmartCollectionRule,
} from './smartCollectionRules';

export type CollectionKind = 'manual' | 'smart';

/** Canonical account-owned collection definition, shared by the editor and backups. */
export interface CollectionDefinition {
  id: string;
  name: string;
  description: string;
  emoji?: string;
  bannerUrl?: string;
  accent: string;
  createdAt: string;
  updatedAt?: string;
  kind?: CollectionKind;
  /** Legacy single-rule shape retained for existing synced collections. */
  rule?: LegacySmartCollectionRule;
  rules?: SmartCollectionRule[];
  matchMode?: SmartCollectionMatchMode;
  coverBookId?: string;
  sortOrder?: number;
}

/** The collection builder and quick-create importer share definition defaults. */
export function createCollectionDefinition(input: {
  id?: string;
  name: string;
  description?: string;
  now?: string;
}): CollectionDefinition {
  const name = input.name.trim();
  if (!name) throw new Error('Enter a collection name.');
  const now = input.now ?? new Date().toISOString();
  return {
    id: input.id || `collection-${crypto.randomUUID()}`,
    name,
    description: input.description?.trim() ?? '',
    accent: 'from-[#76586a] to-[#382b40]',
    createdAt: now,
    updatedAt: now,
    kind: 'manual',
  };
}

/** Append only. Do not overwrite a same-named shelf or infer deletion. */
export function appendNewCollection(definitions: CollectionDefinition[], collection: CollectionDefinition): CollectionDefinition[] {
  if (!Array.isArray(definitions) || definitions.some((item) => !item || typeof item.id !== 'string' || typeof item.name !== 'string')) {
    throw new Error('Saved collections could not be read. Existing data was preserved.');
  }
  if (definitions.some((item) => item.id === collection.id || item.name.trim().toLowerCase() === collection.name.trim().toLowerCase())) {
    throw new Error('A collection with that name already exists. Choose it instead.');
  }
  return [...definitions, collection];
}
