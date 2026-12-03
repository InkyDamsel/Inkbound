import assert from 'node:assert/strict';
import { referenceCatalogStorageKey } from '../src/features/sync/storageKeys';
import { assertReferenceCatalogFits, mergeReferenceCatalogs, planReferenceCsv, referenceMatches, validateReferenceCatalog } from '../src/features/collections/referenceCatalog';

async function run() {
  const collection = { id: 'reference-test', name: 'Test Collection' };
  const header = 'title,author,isbn,format,status,rating,dateRead,progress,tags';
  const rows = [
    'Story One,Author A,9781234567890,,finished,5,2020-01-01,100,catalog',
    'Story Two,Author B,9781234567890,,tbr,3,,0,catalog',
    'Story Three,Author C,9781234567890,,reading,4,,5,catalog',
    'Story One,Author A,9781234567890,paperback,,,,,catalog',
    'Story One,Author A,9781234567890,hardcover,,,,,catalog',
    'Story One,Author A,9781234567890,,finished,5,2020-01-01,100,catalog',
    'Unknown ISBN,Author D,invalid,,,,,,catalog',
    'Missing ISBN,Author E,,,,,,,catalog',
    '"Title, with comma",Author F,,,,,,,catalog',
  ];
  const csv = [header, ...rows].join('\n');
  const plan = await planReferenceCsv(csv, collection);
  assert.equal(plan.rows, 9);
  assert.equal(plan.repeated, 1);
  assert.equal(Object.keys(plan.catalog).length, 8);
  for (const entry of Object.values(plan.catalog)) {
    assert.equal('status' in entry, false);
    assert.equal('rating' in entry, false);
    assert.equal('dateRead' in entry, false);
    assert.equal('progress' in entry, false);
    assert.equal('ownership' in entry, false);
  }
  assert.equal(Object.values(plan.catalog).filter((entry) => entry.isbn === '9781234567890').length, 5);
  assert.equal(Object.values(plan.catalog).filter((entry) => referenceMatches(entry, 'Story Two')).length, 1);
  assert.equal(Object.values(plan.catalog).filter((entry) => referenceMatches(entry, '978-1234567890')).length, 5);
  assert.equal(Object.values(plan.catalog).find((entry) => entry.title === 'Story Two')?.format, undefined);
  const repeat = await planReferenceCsv(csv, { ...collection, name: 'Renamed' });
  assert.deepEqual(Object.keys(repeat.catalog), Object.keys(plan.catalog));
  assert.deepEqual(mergeReferenceCatalogs(plan.catalog, repeat.catalog), mergeReferenceCatalogs(repeat.catalog, plan.catalog));
  assert.deepEqual(Object.keys(mergeReferenceCatalogs(plan.catalog, repeat.catalog)), Object.keys(plan.catalog));
  assert.notEqual(referenceCatalogStorageKey('reader-A'), referenceCatalogStorageKey('reader-B'));
  const shuffled = Object.fromEntries(Object.entries(plan.catalog).reverse().map(([id, entry]) => [id, Object.fromEntries(Object.entries(entry).reverse())]));
  assert.deepEqual(mergeReferenceCatalogs(shuffled), plan.catalog);
  assert.deepEqual(mergeReferenceCatalogs(plan.catalog, undefined, {}), plan.catalog);
  const other = await planReferenceCsv('title,author\nAnother,Author Z', collection);
  assert.equal(Object.keys(mergeReferenceCatalogs(plan.catalog, other.catalog)).length, 9);
  assert.equal(Object.keys(mergeReferenceCatalogs(other.catalog, plan.catalog)).length, 9);
  const first = Object.keys(plan.catalog)[0];
  assert.throws(() => validateReferenceCatalog({ [first]: { ...plan.catalog[first], rating: 5 } }));
  assert.throws(() => mergeReferenceCatalogs(plan.catalog, { [first]: { ...plan.catalog[first], title: 'Conflicting identity' } }));
  assert.throws(() => mergeReferenceCatalogs(plan.catalog, null));
  await assert.rejects(planReferenceCsv('title,author\n"Broken,Author', collection));
  const large = await planReferenceCsv(['title,author,isbn,tags', ...Array.from({ length: 731 }, (_, i) => 'Catalog ' + i + ',Author ' + i + ',,test')].join('\n'), collection);
  assert.equal(Object.keys(large.catalog).length, 731);
  assertReferenceCatalogFits(large.catalog);
  const serialized = JSON.parse(JSON.stringify(large.catalog));
  assert.deepEqual(mergeReferenceCatalogs(large.catalog, serialized), large.catalog);
  // This path never accepts or mutates personal library records.
  const personal = Object.freeze({ title: 'Story One', status: 'finished', rating: 5, progress: 100 });
  const before = JSON.stringify(personal);
  mergeReferenceCatalogs(large.catalog, plan.catalog);
  assert.equal(JSON.stringify(personal), before);
  console.log('Reference catalog regressions passed (including 731 synthetic entries).');
}
void run().catch((error) => { console.error(error); process.exitCode = 1; });
