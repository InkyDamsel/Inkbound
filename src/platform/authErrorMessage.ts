export function friendlyAuthMessage(error: unknown, fallback: string, provider: 'google' | 'apple' | 'email' | 'generic' = 'generic'): string {
  const providerName = provider === 'google' ? 'Google sign-in' : provider === 'apple' ? 'Sign in with Apple' : provider === 'email' ? 'Email sign-in' : 'Sign-in';
  const code = typeof error === 'object' && error && 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
  const rawMessage = typeof error === 'object' && error !== null && 'message' in error ? String(error.message ?? '').trim() : typeof error === 'string' ? error.trim() : '';
  const normalized = `${code} ${rawMessage}`.toLowerCase();

  if (code.includes('auth/email-already-in-use')) return 'That email already belongs to an Inkbound account. Sign in instead. If you originally used Google, sign in with Google and add an email login from your account settings.';
  if (code.includes('auth/invalid-credential') || code.includes('auth/wrong-password')) return provider === 'apple' || provider === 'google' ? `${providerName} could not verify your credentials. Try signing in again with the same account.` : 'The email or password is incorrect.';
  if (code.includes('auth/user-not-found')) return 'No Inkbound account was found for that email.';
  if (code.includes('auth/weak-password')) return 'Choose a stronger password with at least 6 characters.';
  if (code.includes('auth/invalid-email')) return 'Enter a valid email address.';
  if (code.includes('auth/too-many-requests')) return 'Too many attempts. Wait a moment and try again.';
  if (code.includes('auth/provider-already-linked')) return 'Email sign-in is already connected to this account.';
  if (code.includes('auth/credential-already-in-use')) return 'That email login already belongs to another account.';
  if (code.includes('auth/unauthorized-domain')) return `${providerName} is not enabled for this Inkbound web address yet.`;
  if (code.includes('auth/popup-closed-by-user')) return `${providerName} was closed before it finished.`;
  if (code.includes('auth/popup-blocked')) return `Your browser blocked the ${providerName} window. Allow pop-ups for Inkbound and try again.`;
  if (code.includes('auth/operation-not-allowed')) return 'This sign-in provider is temporarily unavailable. Please use another sign-in method for now.';

  if (provider === 'google' && (code === 'inkbound/native-google-timeout' || code === 'inkbound/native-google-pending')) {
    return 'Google sign-in did not return control. Close any Google account picker. If it is stuck, close and reopen Inkbound before trying again.';
  }

  // Android/Google sign-in can surface terse native status codes (for example
  // "10:") instead of a useful Firebase error. Never expose those raw provider
  // strings in the UI; translate known configuration failures and use a safe
  // Inkbound message for everything else.
  if (provider === 'google' && (/^10\s*:?.*$/i.test(rawMessage) || normalized.includes('developer_error') || normalized.includes('developer error'))) {
    return 'Google sign-in is not available in this version of Inkbound. Install the latest beta from Google Play and try again.';
  }
  if (normalized.includes('network') || normalized.includes('offline')) {
    return `Inkbound could not reach ${providerName}. Check your internet connection and try again.`;
  }
  if (normalized.includes('cancel')) {
    return `${providerName} was canceled.`;
  }

  return fallback;
}
