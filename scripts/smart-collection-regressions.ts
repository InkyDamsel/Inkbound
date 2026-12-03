import assert from 'node:assert/strict';
import type { UserBookRecord } from '../src/types';
import {
  smartCollectionMatches,
  smartCollectionOwnershipOptions,
  smartCollectionOwnershipMatches,
  smartCollectionStatusMatches,
  smartCollectionStatusOptions,
  type SmartCollectionRule,
} from '../src/features/collections/smartCollectionRules';

const book: UserBookRecord = {
  id: 'book-1',
  work: {
    id: 'work-1',
    title: 'A Dark and Drowning Tide',
    author: 'Allison Saft',
    summary: '',
    genres: ['Fantasy', 'Romance'],
    seriesName: 'Dark Waters',
    publicationYear: 2024,
  },
  activeEditionId: 'edition-1',
  editions: [{
    id: 'edition-1',
    format: 'ebook',
    pageCount: 384,
    coverGradient: '',
  }],
  status: 'tbr',
  ownership: 'owned',
  progressPages: 0,
  progressMinutes: 0,
  progressPercentage: 0,
  rating: 4.5,
  privateTags: ['dark academia', 'favorites'],
  priority: 'high',
  moods: [],
  collections: [],
  dateAdded: '2026-09-19',
};

const rule = (
  field: SmartCollectionRule['field'],
  operator: SmartCollectionRule['operator'],
  value: string,
): SmartCollectionRule => ({ id: `${field}-${operator}-${value}`, field, operator, value });

assert.equal(smartCollectionMatches(book, [
  rule('title', 'contains', 'dark'),
  rule('status', 'equals', 'tbr'),
], 'all'), true);

assert.equal(smartCollectionMatches(book, [
  rule('title', 'contains', 'dark'),
  rule('status', 'equals', 'finished'),
], 'all'), false);

assert.equal(smartCollectionMatches(book, [
  rule('title', 'contains', 'missing'),
  rule('genre', 'contains', 'romance'),
], 'any'), true);

assert.equal(smartCollectionMatches(book, [
  rule('author', 'not-contains', 'king'),
], 'all'), true);

assert.equal(smartCollectionMatches(book, [
  rule('rating', 'at-least', '4'),
  rule('page-count', 'at-most', '400'),
  rule('progress', 'at-most', '10'),
], 'all'), true);

assert.equal(smartCollectionMatches(book, [
  rule('series', 'contains', 'dark waters'),
  rule('ownership', 'equals', 'owned'),
  rule('priority', 'equals', 'high'),
], 'all'), true);

assert.equal(smartCollectionMatches(book, [
  rule('tag', 'contains', 'academia'),
], 'all'), true);

const parkingLot = { ...book, privateTags: ['Parking Lot', 'Ｆａｎｔａｓｙ'] };
const customBook: UserBookRecord = { ...parkingLot, status: 'custom', customReadingStatusId: 'status-parking' };
const otherCustom: UserBookRecord = { ...customBook, customReadingStatusId: 'status-other' };
const definitions = [{ id: 'status-parking', name: 'Parking Lot', createdAt: '2026-01-01' }, { id: 'status-other', name: 'Buddy Read', createdAt: '2026-01-01' }];
assert.ok(smartCollectionStatusOptions(definitions).some((option) => option.value === 'custom:status-parking' && option.label === 'Parking Lot'));
assert.ok(smartCollectionStatusOptions([{ ...definitions[0], name: 'Renamed' }]).some((option) => option.value === 'custom:status-parking' && option.label === 'Renamed'));
assert.equal(smartCollectionMatches(customBook, [rule('tag', 'contains', 'parking lot'), rule('status', 'equals', 'custom:status-parking')], 'all'), true);
assert.equal(smartCollectionMatches(otherCustom, [rule('tag', 'contains', 'PARKING LOT'), rule('status', 'equals', 'custom:status-parking')], 'all'), false);
assert.equal(smartCollectionStatusMatches(customBook, 'custom:status-parking', 'not-equals'), false);
assert.equal(smartCollectionStatusMatches(otherCustom, 'custom:status-parking', 'not-equals'), true);
assert.equal(smartCollectionStatusMatches(book, 'custom:status-parking'), false);
assert.equal(smartCollectionStatusMatches(book, 'tbr'), true);
assert.equal(smartCollectionStatusMatches(customBook, 'custom'), true);
assert.equal(smartCollectionStatusMatches({ ...customBook, customReadingStatusId: undefined }, 'custom:status-parking', 'not-equals'), false);
assert.equal(smartCollectionMatches(parkingLot, [rule('tag', 'equals', ' parking lot ')], 'all'), true);
assert.equal(smartCollectionMatches(parkingLot, [rule('tag', 'not-equals', 'PARKING LOT')], 'all'), false);
assert.equal(smartCollectionMatches(parkingLot, [rule('tag', 'not-contains', 'pArKiNg')], 'all'), false);
assert.equal(smartCollectionMatches(parkingLot, [rule('tag', 'equals', 'fantasy')], 'all'), true);
assert.deepEqual(parkingLot.privateTags, ['Parking Lot', 'Ｆａｎｔａｓｙ']);
const ownershipDefinitions = [{ id: 'ownership-home', name: 'Home Library', createdAt: '2026-01-01' }, { id: 'ownership-gift', name: 'Gift Shelf', createdAt: '2026-01-01' }];
const customOwned: UserBookRecord = { ...customBook, ownership: 'custom', customOwnershipCategoryId: 'ownership-home' };
const giftOwned: UserBookRecord = { ...customOwned, customOwnershipCategoryId: 'ownership-gift' };
const ownershipOptions = smartCollectionOwnershipOptions(ownershipDefinitions);
assert.ok(ownershipOptions.some((option) => option.value === 'custom:ownership-home' && option.label === 'Home Library'));
assert.ok(ownershipOptions.some((option) => option.value === 'custom' && option.label === 'Any custom ownership'));
assert.ok(smartCollectionOwnershipOptions([{ ...ownershipDefinitions[0], name: 'Renamed' }]).some((option) => option.value === 'custom:ownership-home' && option.label === 'Renamed'));
assert.equal(smartCollectionOwnershipMatches(customOwned, 'custom:ownership-home'), true);
assert.equal(smartCollectionOwnershipMatches(giftOwned, 'custom:ownership-home'), false);
assert.equal(smartCollectionOwnershipMatches(customOwned, 'custom:ownership-home', 'not-equals'), false);
assert.equal(smartCollectionOwnershipMatches(giftOwned, 'custom:ownership-home', 'not-equals'), true);
assert.equal(smartCollectionOwnershipMatches(book, 'owned'), true);
assert.equal(smartCollectionOwnershipMatches(book, 'custom:ownership-home'), false);
assert.equal(smartCollectionOwnershipMatches(customOwned, 'custom'), true);
assert.equal(smartCollectionOwnershipMatches(giftOwned, 'custom'), true);
assert.equal(smartCollectionOwnershipMatches({ ...customOwned, customOwnershipCategoryId: undefined }, 'custom:ownership-home', 'not-equals'), false);
assert.equal(smartCollectionOwnershipMatches({ ...customOwned, ownership: 'owned' }, 'custom:ownership-home'), false);
assert.equal(smartCollectionOwnershipMatches(customOwned, 'custom:'), false);
assert.equal(smartCollectionMatches(customOwned, [rule('ownership', 'equals', 'custom:ownership-home'), rule('status', 'equals', 'custom:status-parking')], 'all'), true);
assert.equal(smartCollectionMatches(giftOwned, [rule('ownership', 'equals', 'custom:ownership-home'), rule('status', 'equals', 'custom:status-parking')], 'all'), false);
assert.equal(smartCollectionMatches(customOwned, [rule('status', 'equals', 'custom:ownership-home')], 'all'), false);
assert.equal(smartCollectionMatches(customOwned, [rule('ownership', 'equals', 'custom:status-parking')], 'all'), false);
console.log('Inkbound smart collection regressions passed.');
