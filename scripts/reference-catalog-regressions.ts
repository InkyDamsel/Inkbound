import assert from 'node:assert/strict';
import { appendNewCollection, createCollectionDefinition, updateReferenceAppearance } from '../src/features/collections/collectionDefinitions';
import { readFileSync } from 'node:fs';
import { referenceCatalogStorageKey } from '../src/features/sync/storageKeys';
import { assertReferenceCatalogFits, mergeReferenceCatalogs, planReferenceCsv, referenceCollectionChoices, referenceCollectionSummaries, referenceCoverUrl, referenceMatches, validateReferenceCatalog } from '../src/features/collections/referenceCatalog';

async function run() {
  const original = createCollectionDefinition({ id: 'old', name: 'Existing', now: '2026-12-02T00:00:00Z' });
  const created = createCollectionDefinition({ id: 'new', name: '  Reference shelf  ', description: '  Catalog  ', now: '2026-12-02T00:00:00Z' });
  const originals = [original];
  assert.equal(created.kind, 'manual');
  assert.equal(created.name, 'Reference shelf');
  assert.equal(created.description, 'Catalog');
  assert.deepEqual(appendNewCollection(originals, created), [original, created]);
  assert.deepEqual(originals, [original]);
  assert.throws(() => appendNewCollection(originals, { ...created, name: ' EXISTING ' }));
  assert.throws(() => appendNewCollection(originals, { ...created, id: 'old' }));
  assert.throws(() => appendNewCollection([null] as never, created));
  assert.throws(() => createCollectionDefinition({ name: ' ' }));
  const collection = { id: 'reference-test', name: 'Test Collection' };
  assert.equal(referenceCoverUrl({ isbn: '037304075X' }), 'https://covers.openlibrary.org/b/isbn/037304075X-M.jpg?default=false');
  assert.equal(referenceCoverUrl({ isbn: '978-0-545-39210-5' }), 'https://covers.openlibrary.org/b/isbn/9780545392105-M.jpg?default=false');
  assert.equal(referenceCoverUrl({ isbn: 'invalid' }), undefined);
  assert.equal(referenceCoverUrl({}), undefined);
  assert.equal(referenceCoverUrl({ isbn: '9780545392106' }), undefined);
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
  const definitions = [{ ...collection, kind: 'smart', rules: [{ field: 'tag', value: 'example' }] }, { id: 'manual-test', name: 'Another shelf', kind: 'manual' }];
  const definitionsBefore = JSON.stringify(definitions);
  const destinations = referenceCollectionChoices(definitions, {}, 'import');
  assert.equal(destinations.get(collection.id)?.available, true, 'Existing smart shelves are valid reference destinations');
  assert.equal(destinations.get('manual-test')?.available, true, 'Existing manual shelves are valid reference destinations');
  assert.equal(referenceCollectionChoices(definitions, plan.catalog, 'browse').size, 1, 'Browse shows only populated reference catalogs');
  assert.equal(referenceCollectionChoices([], plan.catalog, 'browse').get(collection.id)?.available, false, 'Orphaned reference catalogs remain browseable');
  assert.equal(referenceCollectionChoices([], plan.catalog, 'import').size, 0, 'Missing definitions cannot authorize import');
  const summaries = referenceCollectionSummaries(definitions, plan.catalog);
  assert.equal(summaries.length, 1, 'Only populated reference cards are visible');
  assert.equal(summaries[0].id, collection.id);
  assert.equal(summaries[0].count, Object.keys(plan.catalog).length, 'Counts reflect references, not personal membership');
  const orphan = referenceCollectionSummaries([], plan.catalog)[0];
  assert.equal(orphan.available, false);
  assert.equal(orphan.count, summaries[0].count);
  assert.equal(referenceCollectionSummaries([{id:collection.id,name:'Renamed shelf'}], plan.catalog)[0].name, 'Renamed shelf');
  assert.deepEqual(referenceCollectionSummaries(definitions, {}), []);
  const beforeDefinitions = JSON.stringify(definitions);
  const appearance = { name: 'My reference shelf', description: 'Gift shopping', bannerUrl: '' };
  const customized = updateReferenceAppearance(definitions, collection.id, appearance);
  assert.equal(JSON.stringify(definitions), beforeDefinitions);
  assert.equal(customized.find((item) => item.id === collection.id)?.name, collection.name);
  assert.equal(referenceCollectionSummaries(customized, plan.catalog)[0].name, appearance.name);
  const recovered = updateReferenceAppearance([], collection.id, appearance);
  assert.equal(recovered[0].referenceOnly, true);
  assert.equal(recovered[0].id, collection.id);
  assert.equal(referenceCollectionSummaries(recovered, plan.catalog)[0].count, summaries[0].count);
  assert.equal(referenceCollectionChoices(recovered, {}, 'import').get(collection.id)?.name, appearance.name);
  assert.deepEqual(recovered[0].referenceAppearance, appearance);
  assert.throws(() => updateReferenceAppearance([], collection.id, {...appearance, name: ''}));
  assert.equal(JSON.stringify(definitions), definitionsBefore, 'Reference destinations do not mutate smart rules');
  const importCenter = readFileSync('src/components/ImportCenterScreen.tsx', 'utf8');
  const collectionsScreen = readFileSync('src/components/CollectionsScreen.tsx', 'utf8');
  const referencePanel = readFileSync('src/components/ReferenceCatalogPanel.tsx', 'utf8');
  assert.match(importCenter, /centerView === 'reference' \? <ReferenceCatalogImport \/>/);
  // JSX prop expressions can contain =>. Match through the self-closing tag,
  // not the first > character inside an expression.
  const browsePanel = collectionsScreen.match(/<ReferenceCatalogPanel\b[\s\S]*?\/>/)?.[0];
  assert.ok(browsePanel, 'Collections must render the reference catalog panel');
  assert.match(browsePanel, /\bmode="browse"/, 'Collections must use browse mode');
  assert.match(referencePanel, /mode === 'import' && selected\.available/);
  assert.ok(referencePanel.includes('referenceCollectionSummaries(collections, catalog)'));
  assert.ok(referencePanel.includes('Open Collection'));
  assert.ok(referencePanel.includes('Catalog only'));
  assert.ok(referencePanel.includes('{selected && <section'));
  assert.ok(!referencePanel.includes("choices.size === 1"));
  assert.ok(referencePanel.includes('ReferenceLibraryAction'));
  assert.ok(collectionsScreen.includes('selectedCollectionId={selectedReferenceCollectionId}'));
  assert.ok(collectionsScreen.indexOf('</ResponsiveGrid>') < collectionsScreen.indexOf('<ReferenceCatalogPanel'));

  // The browser input must not show an empty native filename after parsing.
  assert.match(referencePanel, /type="file" accept="\.csv,text\/csv" className="hidden"/);
  assert.match(referencePanel, /!activePreview \? <div/);
  assert.match(referencePanel, /activePreview\.fileName/);
  assert.match(referencePanel, /fileInputRef\.current\?\.click\(\)/);
  assert.match(referencePanel, /disabled=\{busy \|\| newCount === 0\}/);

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
