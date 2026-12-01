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
