// The canonical catalog/library contract already uses numeric 0 for an
// unknown publication year. A provider's missing year is not today's year.
export function detectiveKnownPublicationYear(...evidence: unknown[]): number {
  for (const value of evidence) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 9999) {
      return value;
    }
  }
  return 0;
}
