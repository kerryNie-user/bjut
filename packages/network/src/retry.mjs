function defaultSleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function retryLogin(
  operation,
  { attempts = 3, delays = [1_000, 3_000], sleep = defaultSleep } = {},
) {
  let lastResult;
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      lastResult = await operation(attempt + 1);
      if (lastResult.success || lastResult.credentialRejected
        || ['account_suffix_mismatch', 'unsupported_login_method', 'login_failed'].includes(lastResult.code)) return lastResult;
      lastError = null;
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts - 1) await sleep(delays[Math.min(attempt, delays.length - 1)] ?? 0);
  }
  if (lastError) throw lastError;
  return lastResult;
}
