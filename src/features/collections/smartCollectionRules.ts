import type {
  Format,
  Priority,
  UserBookRecord,
} from '../../types';
import { getActiveEdition, getBookReadingState } from '../reading/bookReadingState';
import { OWNERSHIP_OPTIONS, READING_STATUS_OPTIONS } from '../../domain/libraryTaxonomy';
import { tagIdentity } from '../library/privateTags';
import type { CustomReadingStatus } from '../reading/customReadingStatuses';
import type { CustomOwnershipCategory } from '../ownership/customOwnershipCategories';

export type SmartCollectionMatchMode = 'all' | 'any';

export type SmartCollectionField =
  | 'title'
  | 'author'
  | 'series'
  | 'genre'
  | 'tag'
  | 'status'
  | 'format'
  | 'ownership'
  | 'priority'
  | 'rating'
  | 'year'
  | 'page-count'
  | 'progress';

export type SmartCollectionOperator =
  | 'contains'
  | 'not-contains'
  | 'equals'
  | 'not-equals'
  | 'at-least'
  | 'at-most';

export interface SmartCollectionRule {
  id: string;
  field: SmartCollectionField;
  operator: SmartCollectionOperator;
  value: string;
}

export interface LegacySmartCollectionRule {
  field: 'status' | 'format' | 'rating' | 'tag' | 'author' | 'title' | 'year';
  value: string;
}

export const SMART_COLLECTION_FIELD_OPTIONS: Array<{
  value: SmartCollectionField;
  label: string;
}> = [
  { value: 'title', label: 'Title' },
  { value: 'author', label: 'Author' },
  { value: 'series', label: 'Series' },
  { value: 'genre', label: 'Genre' },
  { value: 'tag', label: 'Tag' },
  { value: 'status', label: 'Status' },
  { value: 'format', label: 'Format' },
  { value: 'ownership', label: 'Ownership' },
  { value: 'priority', label: 'Priority' },
  { value: 'rating', label: 'Rating' },
  { value: 'year', label: 'Publication year' },
  { value: 'page-count', label: 'Page count' },
  { value: 'progress', label: 'Progress %' },
];

const textFields = new Set<SmartCollectionField>(['title', 'author', 'series', 'genre', 'tag']);
const enumFields = new Set<SmartCollectionField>(['status', 'format', 'ownership', 'priority']);
const numericFields = new Set<SmartCollectionField>(['rating', 'year', 'page-count', 'progress']);

export function smartCollectionOperatorOptions(field: SmartCollectionField): Array<{
  value: SmartCollectionOperator;
  label: string;
}> {
  if (textFields.has(field)) {
    return [
      { value: 'contains', label: 'contains' },
      { value: 'not-contains', label: 'does not contain' },
      { value: 'equals', label: 'equals' },
      { value: 'not-equals', label: 'does not equal' },
    ];
  }
  if (enumFields.has(field)) {
    return [
      { value: 'equals', label: 'is' },
      { value: 'not-equals', label: 'is not' },
    ];
  }
  if (numericFields.has(field)) {
    return [
      { value: 'at-least', label: 'at least' },
      { value: 'at-most', label: 'at most' },
      { value: 'equals', label: 'equals' },
    ];
  }
  return [{ value: 'equals', label: 'is' }];
}

export function defaultSmartCollectionOperator(field: SmartCollectionField): SmartCollectionOperator {
  if (textFields.has(field)) return 'contains';
  if (numericFields.has(field)) return 'at-least';
  return 'equals';
}

export function createSmartCollectionRule(
  field: SmartCollectionField = 'title',
  value = '',
): SmartCollectionRule {
  return {
    id: crypto.randomUUID(),
    field,
    operator: defaultSmartCollectionOperator(field),
    value,
  };
}

const normalized = (value?: string) => value?.trim().toLowerCase() ?? '';

function compareText(actual: string, expected: string, operator: SmartCollectionOperator): boolean {
  const left = normalized(actual);
  const right = normalized(expected);
  if (!right) return false;
  if (operator === 'contains') return left.includes(right);
  if (operator === 'not-contains') return !left.includes(right);
  if (operator === 'not-equals') return left !== right;
  return left === right;
}

function compareTextArray(actual: string[], expected: string, operator: SmartCollectionOperator, identity: (value: string) => string = normalized): boolean {
  const values = actual.map(identity);
  const right = identity(expected);
  if (!right) return false;
  if (operator === 'contains') return values.some((value) => value.includes(right));
  if (operator === 'not-contains') return values.every((value) => !value.includes(right));
  if (operator === 'not-equals') return values.every((value) => value !== right);
  return values.some((value) => value === right);
}

function compareEnum(actual: string | undefined, expected: string, operator: SmartCollectionOperator): boolean {
  const matches = normalized(actual) === normalized(expected);
  return operator === 'not-equals' ? !matches : matches;
}

/** Both account-defined enum domains use the same stable custom:<id>
 * selection as Book Details. Labels are presentation, not rule identity. */
type SelectionOption = { value: string; label: string };
function customSelectionOptions(builtIn: readonly SelectionOption[], definitions: readonly { id: string; name: string }[]): SelectionOption[] {
  return [
    ...builtIn,
    ...definitions.filter((definition) => Boolean(definition?.id && definition?.name?.trim()))
      .slice().sort((a, b) => a.name.localeCompare(b.name))
      .map((definition) => ({ value: `custom:${definition.id}`, label: definition.name })),
  ];
}

export function smartCollectionStatusOptions(definitions: readonly CustomReadingStatus[]): SelectionOption[] {
  return customSelectionOptions(READING_STATUS_OPTIONS, definitions);
}

export function smartCollectionOwnershipOptions(definitions: readonly CustomOwnershipCategory[]): SelectionOption[] {
  // Retain the existing generic custom rule's semantics. A specific custom
  // category is opt-in; never reinterpret a legacy rule as a particular ID.
  return customSelectionOptions(OWNERSHIP_OPTIONS.map((option) => option.value === 'custom'
    ? { ...option, label: 'Any custom ownership' } : option), definitions);
}

function compareCustomEnum(actual: string | undefined, customId: string | undefined, value: string, operator: SmartCollectionOperator): boolean {
  if (value.startsWith('custom:')) {
    const id = value.slice('custom:'.length);
    if (!id || !actual || (actual === 'custom' && !customId)) return false;
    const matches = actual === 'custom' && customId === id;
    return operator === 'not-equals' ? !matches : matches;
  }
  return compareEnum(actual, value, operator);
}

export function smartCollectionStatusMatches(book: Pick<UserBookRecord, 'status' | 'customReadingStatusId'>, value: string, operator: SmartCollectionOperator = 'equals'): boolean {
  return compareCustomEnum(book.status, book.customReadingStatusId, value, operator);
}

export function smartCollectionOwnershipMatches(book: Pick<UserBookRecord, 'ownership' | 'customOwnershipCategoryId'>, value: string, operator: SmartCollectionOperator = 'equals'): boolean {
  return compareCustomEnum(book.ownership, book.customOwnershipCategoryId, value, operator);
}

function compareNumber(actual: number | undefined, expected: string, operator: SmartCollectionOperator): boolean {
  const right = Number(expected);
  if (actual === undefined || !Number.isFinite(actual) || !Number.isFinite(right)) return false;
  if (operator === 'at-least') return actual >= right;
  if (operator === 'at-most') return actual <= right;
  return actual === right;
}

export function smartCollectionRuleMatches(book: UserBookRecord, rule: SmartCollectionRule): boolean {
  if (!rule.value.trim()) return false;

  switch (rule.field) {
    case 'title':
      return compareText(book.work.title, rule.value, rule.operator);
    case 'author':
      return compareText(book.work.author, rule.value, rule.operator);
    case 'series':
      return compareText(book.work.seriesName ?? '', rule.value, rule.operator);
    case 'genre':
      return compareTextArray(book.work.genres ?? [], rule.value, rule.operator);
    case 'tag':
      return compareTextArray(book.privateTags ?? [], rule.value, rule.operator, tagIdentity);
    case 'status':
      return smartCollectionStatusMatches(book, rule.value, rule.operator);
    case 'format':
      return compareEnum(getActiveEdition(book)?.format as Format | undefined, rule.value, rule.operator);
    case 'ownership':
      return smartCollectionOwnershipMatches(book, rule.value, rule.operator);
    case 'priority':
      return compareEnum(book.priority as Priority, rule.value, rule.operator);
    case 'rating':
      return compareNumber(book.rating, rule.value, rule.operator);
    case 'year':
      return compareNumber(book.work.publicationYear, rule.value, rule.operator);
    case 'page-count':
      return compareNumber(getActiveEdition(book)?.pageCount, rule.value, rule.operator);
    case 'progress':
      return compareNumber(getBookReadingState(book).progressPercentage, rule.value, rule.operator);
    default:
      return false;
  }
}

export function smartCollectionMatches(
  book: UserBookRecord,
  rules: SmartCollectionRule[],
  matchMode: SmartCollectionMatchMode,
): boolean {
  const activeRules = rules.filter((rule) => rule.value.trim());
  if (activeRules.length === 0) return false;
  return matchMode === 'any'
    ? activeRules.some((rule) => smartCollectionRuleMatches(book, rule))
    : activeRules.every((rule) => smartCollectionRuleMatches(book, rule));
}

export function migrateLegacySmartCollectionRule(
  rule?: LegacySmartCollectionRule,
): SmartCollectionRule[] {
  if (!rule?.value?.trim()) return [];

  const field = rule.field as SmartCollectionField;
  const operator: SmartCollectionOperator =
    field === 'rating' ? 'at-least'
      : field === 'author' || field === 'title' ? 'contains'
        : 'equals';

  return [{
    id: crypto.randomUUID(),
    field,
    operator,
    value: rule.value,
  }];
}
