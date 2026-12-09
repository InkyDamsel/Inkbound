import { createPngZip } from '../export/createPngZip';
import type { YearlyShelfExportMode } from './yearlyBookshelf';

interface Options {
  year: string;
  mode: YearlyShelfExportMode;
  pageCount: number;
  renderPage: (index: number) => Promise<{ filename: string; blob: Blob }>;
  onProgress?: (page: number, total: number) => void;
}

/** Reuse the same PNG ZIP writer as Year in Books. Generate pages in order,
 * one canvas at a time. Do not publish a partial archive if any page fails. */
export async function createYearlyShelfPagesZip({ year, mode, pageCount, renderPage, onProgress }: Options) {
  if (!Number.isInteger(pageCount) || pageCount < 2 || pageCount > 65535) throw new RangeError('Invalid shelf page count.');
  const files: File[] = [];
  const names = new Set<string>();
  let bytes = 0;
  for (let index = 0; index < pageCount; index++) {
    onProgress?.(index + 1, pageCount);
    const { filename, blob } = await renderPage(index);
    if (!/^inkbound-reading-shelf-\d{4}-(?:page|part)-\d+-of-\d+\.png$/.test(filename) || names.has(filename) || blob.type !== 'image/png' || !blob.size) {
      throw new Error('Could not prepare all shelf images.');
    }
    names.add(filename);
    bytes += blob.size;
    // Existing ZIP writer uses ZIP32. Reject unrepresentable archives rather
    // than wrapping offsets or creating a corrupt file.
    if (bytes + pageCount * 256 + 22 >= 0xffffffff) throw new Error('Shelf archive is too large. Choose smaller exports.');
    files.push(new File([blob], filename, { type: 'image/png' }));
  }
  return {
    filename: `inkbound-reading-shelf-${year}-${mode === 'pages' ? 'all-pages' : 'all-parts'}.zip`,
    blob: await createPngZip(files),
  };
}
