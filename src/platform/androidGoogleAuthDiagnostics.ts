/**
 * Privacy-safe Android Google authentication diagnostics.
 *
 * The Android Credential Manager and Firebase JS Auth are separate stages.
 * Never include credential contents, raw exception messages, account IDs or
 * tokens in on-screen errors. Preserve only allowlisted error identifiers.
 */
export type AndroidGoogleAuthStage = 'credential' | 'firebase';

export function androidGoogleAuthFailure(stage: AndroidGoogleAuthStage, error: unknown): Error & { code: string } {
  const rawCode = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code ?? '') : '';
  const rawMessage = error instanceof Error ? error.message : '';
  const message = `${rawCode} ${rawMessage}`.toLowerCase();
  const category = /(?:^|[^a-z])(?:10:|developer_error|developer error)/i.test(message)
    ? 'configuration'
    : /(?:network|offline|connection|unavailablenetwork)/.test(message)
      ? 'network'
      : /(?:cancel|canceled|cancelled)/.test(message)
        ? 'canceled'
        : /(?:timeout|pending|in.progress)/.test(message)
          ? 'pending'
          : /(?:credential_not_available|no.credential|credential.not.available)/.test(message)
            ? 'unavailable'
            : 'unknown';
  const safeCode = /^(?:auth\/[a-z0-9-]{1,60}|[A-Z][A-Z0-9_]{2,49}|[0-9]{1,3}|inkbound\/native-google-(?:timeout|pending))$/.test(rawCode)
    ? rawCode : 'unclassified';
  const stageTag = stage === 'credential' ? 'C' : 'F';
  const description = stage === 'credential'
    ? 'Google account selection failed before Inkbound received a usable credential.'
    : 'Google returned a credential, but Inkbound could not complete Firebase sign-in.';
  const wrapped = new Error(`${description} (IG-${stageTag}-${category.toUpperCase()}, ${safeCode})`);
  return Object.assign(wrapped, { code: `inkbound/android-google-${stage}-${category}` });
}
