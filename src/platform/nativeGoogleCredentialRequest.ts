// Android-only adapter helper. This bounds the JS wait, not the OS activity.
// Do not retry while the original native request is outstanding: the native
// plugin may have saved a call and a stale credential could be returned later.
function requestError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

export function createNativeGoogleCredentialRequest<T>(
  request: () => Promise<T>,
  timeoutMs = 90_000,
): () => Promise<T> {
  let inFlight = false;
  return async () => {
    if (inFlight) {
      throw requestError('inkbound/native-google-pending', 'A Google credential request is still pending. Close and reopen Inkbound if the picker is stuck.');
    }
    inFlight = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A synchronous plugin throw is also handled as a rejected request.
    const native = Promise.resolve().then(request).then(
      (result) => { inFlight = false; return result; },
      (error: unknown) => { inFlight = false; throw error; },
    );
    try {
      return await Promise.race([
        native,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(requestError('inkbound/native-google-timeout', 'Google sign-in did not return control. Close the picker or reopen Inkbound before retrying.')), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}
