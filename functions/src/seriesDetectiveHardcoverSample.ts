// Experimental representative hydration is local-demo only. Never enable it
// from a production callable payload before ownership reconciliation is ready.
export const HARDCOVER_SAMPLE_WORK_LIMIT = 120;
export const HARDCOVER_SAMPLE_EDITION_LIMIT = 3;
export const allowHardcoverSample = (requested: unknown, emulator: string | undefined, project: string | undefined): boolean =>
  requested === true && emulator === 'true' && project === 'demo-inkbound';

export function planHardcoverSampleWorks(roster: Iterable<number>, discovered: Iterable<number>) {
  const ids = [...new Set([...roster, ...discovered])].filter((id) => Number.isSafeInteger(id) && id > 0);
  return { ids: ids.slice(0, HARDCOVER_SAMPLE_WORK_LIMIT), truncated: ids.length > HARDCOVER_SAMPLE_WORK_LIMIT };
}

type SampleEdition = { id?: number | string; book_id?: number | string };
export function collectHardcoverSample<T extends SampleEdition>(rows: unknown, requestedIds: readonly number[]) {
  const editions: T[] = [];
  const reasons = new Set<string>();
  const requested = new Set(requestedIds);
  const seenWorks = new Set<number>();
  const seenEditions = new Set<string>();
  if (!Array.isArray(rows)) reasons.add('sample-response-shape');
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = Number(row?.id);
    if (!requested.has(id) || seenWorks.has(id) || !Array.isArray(row?.editions)) {
      reasons.add('sample-unexpected-work');
      continue;
    }
    seenWorks.add(id);
    if (row.editions.length > HARDCOVER_SAMPLE_EDITION_LIMIT) reasons.add('sample-edition-limit-exceeded');
    for (const edition of row.editions.slice(0, HARDCOVER_SAMPLE_EDITION_LIMIT)) {
      const editionId = Number(edition?.id);
      if (!Number.isSafeInteger(editionId) || editionId <= 0 || Number(edition?.book_id) !== id || seenEditions.has(String(editionId))) {
        reasons.add('sample-unexpected-edition');
        continue;
      }
      seenEditions.add(String(editionId));
      editions.push(edition as T);
    }
  }
  if (requestedIds.some((id) => !seenWorks.has(id))) reasons.add('sample-work-details-incomplete');
  return { editions, reasons: [...reasons], sampledWorkCount: seenWorks.size };
}
