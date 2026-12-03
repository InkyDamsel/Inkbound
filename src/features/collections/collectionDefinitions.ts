import type {
  LegacySmartCollectionRule,
  SmartCollectionMatchMode,
  SmartCollectionRule,
} from './smartCollectionRules';

export type CollectionKind = 'manual' | 'smart';
export interface ReferenceAppearance {
  name: string;
  description: string;
  /** Empty string is explicit removal, not permission to restore the old banner. */
  bannerUrl: string;
}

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
  /** Recovered catalog-only definition: never a personal membership shelf. */
  referenceOnly?: boolean;
  referenceAppearance?: ReferenceAppearance;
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

/** Reference presentation may differ from a linked personal shelf. */
export function referenceDisplayName(definition: Pick<CollectionDefinition, 'name' | 'referenceAppearance'>): string {
  return definition.referenceAppearance?.name ?? definition.name;
}

/** Preserve all personal fields and all other definitions. Orphan catalogs
 * regain a definition with their original ID, never a newly assigned ID. */
export function updateReferenceAppearance(
  definitions: CollectionDefinition[], id: string, appearance: ReferenceAppearance, now = new Date().toISOString(),
): CollectionDefinition[] {
  if (!Array.isArray(definitions) || definitions.some((item) => !item || typeof item.id !== 'string' || typeof item.name !== 'string')) {
    throw new Error('Saved collections could not be read. Existing data was preserved.');
  }
  const name = appearance.name.trim();
  if (!name || name.length > 80) throw new Error('Enter a collection name of up to 80 characters.');
  if (appearance.description.length > 240) throw new Error('Keep the description under 240 characters.');
  const display = { name, description: appearance.description.trim(), bannerUrl: appearance.bannerUrl };
  if (definitions.some((item) => item.id !== id && referenceDisplayName(item).trim().toLowerCase() === name.toLowerCase())) {
    throw new Error('A collection with that name already exists.');
  }
  const current = definitions.find((item) => item.id === id);
  if (current) return definitions.map((item) => item.id === id ? { ...item, referenceAppearance: display, updatedAt: now } : item);
  // An orphan is a catalog only. Keep its definition distinct from personal shelves.
  return [...definitions, { ...createCollectionDefinition({ id, name, now }), referenceOnly: true, referenceAppearance: display }];
}
