import assert from 'node:assert/strict';
import { createYearlyShelfPagesZip } from '../src/features/reading/yearlyBookshelfZip';
import { yearlyShelfExportParts } from '../src/features/reading/yearlyBookshelf';

async function main() {
  const parts = yearlyShelfExportParts(Array.from({ length: 500 }, (_, index) => index), 'pages');
  const order: number[] = [];
  const progress: number[] = [];
  let rendering = false;
  const data = parts.map(part => new TextEncoder().encode(part.join(',')));
  const result = await createYearlyShelfPagesZip({
    year: '2026', mode: 'pages', pageCount: parts.length,
    onProgress: (page, total) => { assert.equal(total, 5); progress.push(page); },
    renderPage: async (index) => {
      assert.equal(rendering, false);
      rendering = true;
      order.push(index);
      await Promise.resolve();
      rendering = false;
      return { filename: `inkbound-reading-shelf-2026-page-${index + 1}-of-5.png`, blob: new Blob([data[index]], { type: 'image/png' }) };
    },
  });
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
  assert.deepEqual(progress, [1, 2, 3, 4, 5]);
  assert.equal(result.filename, 'inkbound-reading-shelf-2026-all-pages.zip');
  assert.equal(result.blob.type, 'application/zip');
  const bytes = new Uint8Array(await result.blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const decoder = new TextDecoder();
  let offset = 0;
  for (let index = 0; index < parts.length; index++) {
    assert.equal(view.getUint32(offset, true), 0x04034b50);
    const length = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const nameStart = offset + 30;
    assert.equal(decoder.decode(bytes.slice(nameStart, nameStart + nameLength)), `inkbound-reading-shelf-2026-page-${index + 1}-of-5.png`);
    const start = nameStart + nameLength;
    assert.deepEqual(bytes.slice(start, start + length), data[index]);
    offset = start + length;
  }
  assert.equal(view.getUint32(offset, true), 0x02014b50);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  assert.equal(view.getUint16(end + 10, true), 5);
  assert.equal(view.getUint32(end + 16, true), offset);
  const visited: number[] = [];
  await assert.rejects(createYearlyShelfPagesZip({
    year: '2026', mode: 'pages', pageCount: 3,
    renderPage: async index => {
      visited.push(index);
      if (index === 1) throw new Error('Synthetic render failure');
      return { filename: 'inkbound-reading-shelf-2026-page-1-of-3.png', blob: new Blob(['test'], { type: 'image/png' }) };
    },
  }), /Synthetic render failure/);
  assert.deepEqual(visited, [0, 1]);
  await assert.rejects(createYearlyShelfPagesZip({
    year: '2026', mode: 'full', pageCount: 2,
    renderPage: async () => ({ filename: 'inkbound-reading-shelf-2026-part-1-of-2.png', blob: new Blob(['test'], { type: 'image/png' }) }),
  }), /Could not prepare all shelf images/);
  console.log('Yearly shelf ZIP ordered entries, byte preservation, progress and failure regressions passed.');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
