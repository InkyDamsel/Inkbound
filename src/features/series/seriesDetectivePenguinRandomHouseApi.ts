import { httpsCallable } from 'firebase/functions';
import { functions } from '../../lib/firebase';
import type { SeriesDetectiveCatalogResponse } from './seriesDetectiveCatalogTypes';

interface SeriesDetectivePrhPayload {
  groups?: SeriesDetectiveCatalogResponse['groups'];
  totalItems?: number;
  providerStatus?: SeriesDetectiveCatalogResponse['providerStatus'];
  providerErrorCode?: string;
}

export async function searchSeriesDetectivePenguinRandomHouse(
  query: string,
  expandSeries = false,
  options: {
    exactTitle?: string;
    authorBibliography?: boolean;
    seriesName?: string;
    anchorTitles?: string[];
  } = {},
): Promise<SeriesDetectiveCatalogResponse> {
  const trimmed = query.trim();
  if (!trimmed) return { groups: [], totalItems: 0, providerStatus: 'ok' };
  if (!functions) return { groups: [], totalItems: 0, providerStatus: 'unavailable', providerErrorCode: 'firebase-unavailable' };

  try {
    const callable = httpsCallable<{
      query: string;
      expandSeries?: boolean;
      authorBibliography?: boolean;
      exactTitle?: string;
      seriesName?: string;
      anchorTitles?: string[];
    }, SeriesDetectivePrhPayload>(
      functions,
      'searchSeriesDetectivePenguinRandomHouse',
    );
    const response = await callable({
      query: trimmed,
      expandSeries,
      authorBibliography: options.authorBibliography === true,
      exactTitle: options.exactTitle?.trim() || undefined,
      seriesName: options.seriesName?.trim() || undefined,
      anchorTitles: options.anchorTitles?.map((title) => title.trim()).filter(Boolean).slice(0, 12),
    });
    const groups = Array.isArray(response.data.groups) ? response.data.groups : [];
    return {
      groups,
      providerStatus: response.data.providerStatus ?? 'ok',
      providerErrorCode: response.data.providerErrorCode,
      totalItems: typeof response.data.totalItems === 'number'
        ? response.data.totalItems
        : groups.length,
    };
  } catch (error) {
    console.warn('Series Detective Penguin Random House provider unavailable.', error);
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code : 'unknown';
    return { groups: [], totalItems: 0, providerStatus: 'unavailable', providerErrorCode: code };
  }
}

/** Reuse the existing server author endpoint; a successful empty bibliography
 * is not proof of absence. Fall back to the existing work search. */
export async function searchDetectivePrhAuthor(author: string, signal?: AbortSignal): Promise<SeriesDetectiveCatalogResponse> {
  const trimmed = author.trim();
  if (!trimmed) return { groups: [], totalItems: 0, providerStatus: 'ok' };
  const bibliography = await searchSeriesDetectivePenguinRandomHouse(trimmed, false, { authorBibliography: true });
  if (bibliography.groups.length && bibliography.providerStatus === 'ok') return bibliography;
  if (signal?.aborted) return bibliography;
  const fallback = await searchSeriesDetectivePenguinRandomHouse(trimmed);
  const groups = [...bibliography.groups, ...fallback.groups];
  return {
    groups,
    totalItems: groups.length,
    providerStatus: bibliography.providerStatus === 'ok' ? fallback.providerStatus
      : fallback.providerStatus === 'ok' || groups.length ? 'partial' : fallback.providerStatus,
    providerErrorCode: bibliography.providerErrorCode ?? fallback.providerErrorCode,
  };
}
