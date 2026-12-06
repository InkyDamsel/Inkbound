import type { Format } from '../../types';

export type SeriesDetectiveSource = 'google-books' | 'open-library' | 'hardcover' | 'penguin-random-house';

export interface SeriesDetectiveMembership {
  name: string;
  position?: number;
  provider: SeriesDetectiveSource;
  externalSeriesId?: string;
}

export interface SeriesDetectiveEdition {
  source: SeriesDetectiveSource;
  externalEditionId: string;
  title: string;
  subtitle?: string;
  authors: string[];
  publisherSummary?: string;
  genres: string[];
  publisher?: string;
  publicationDate?: string;
  publicationYear: number;
  language?: string;
  format: Format;
  isbn10?: string;
  isbn13?: string;
  asin?: string;
  pageCount?: number;
  coverUrl?: string;
  editionName?: string;
  binding?: string;
  specialFeatures: string[];
  seriesName?: string;
  seriesOrder?: number;
  /** All catalog memberships; legacy seriesName remains for older providers. */
  seriesMemberships?: SeriesDetectiveMembership[];
}

export interface SeriesDetectiveWorkGroup {
  key: string;
  /** Transient observed provider keys retained through Detective reconciliation. */
  observedWorkKeys?: string[];
  title: string;
  subtitle?: string;
  authors: string[];
  publisherSummary?: string;
  genres: string[];
  editions: SeriesDetectiveEdition[];
}

export interface SeriesDetectiveCatalogResponse {
  groups: SeriesDetectiveWorkGroup[];
  totalItems: number;
  /** Empty results are not proof of an empty bibliography when a provider failed. */
  providerStatus?: 'ok' | 'partial' | 'unavailable' | 'rate-limited' | 'timed-out';
  providerErrorCode?: string;
  /** Retrieval phases, not proof that a series or its editions are complete. */
  providerDiagnostics?: {
    workStatus: 'ok' | 'partial';
    editionStatus: 'ok' | 'partial';
    workReasons: string[];
    editionReasons: string[];
    ownedIsbnCount?: number;
    matchedOwnedIsbnEditions?: number;
  };
}
