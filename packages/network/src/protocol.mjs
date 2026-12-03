export function parseJsonp(text) {
  const match = String(text).trim().match(/^[A-Za-z_$][\w.$]*\s*\(([\s\S]*)\)\s*;?$/);
  if (!match) throw new Error("Invalid JSONP response");
  try {
    return JSON.parse(match[1]);
  } catch {
    throw new Error("Invalid JSONP payload");
  }
}

export function buildUrl(base, path, params = {}) {
  const url = new URL(path, base);
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, String(item ?? ""));
    } else {
      url.searchParams.set(key, String(value ?? ""));
    }
  }
  return url.toString();
}

const transportCodes = new Set([
  "ETIMEDOUT", "ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH",
  "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ENODATA", "ESERVFAIL", "EREFUSED", "ETIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
]);

export function networkErrorCode(error) {
  const code = error?.code ?? error?.cause?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]+$/.test(code) ? code : null;
}

export function isTransportError(error) {
  return error?.transportFailure === true || error?.name === "TimeoutError" || transportCodes.has(networkErrorCode(error));
}

export async function fetchText(
  url,
  { fetchImpl = fetch, timeout = 5_000, redirect = "manual", method = "GET", signal } = {},
) {
  try {
    const response = await fetchImpl(url, {
      method,
      redirect,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      headers: { "user-agent": "BJUTNetwork/0.1" },
    });
    const body = method === "HEAD" ? "" : (await response.text()).slice(0, 1024 * 1024);
    return { response, body };
  } catch (error) {
    const code = networkErrorCode(error);
    const detail = code ? ` (${code})` : "";
    // Keep safe diagnostic metadata, never the request URL or an arbitrary error
    // message: campus authentication URLs contain the account and password.
    const failure = new Error(`Network request failed: ${error?.name === "TimeoutError" ? "timeout" : "unreachable"}${detail}`);
    if (code) failure.code = code;
    failure.transportFailure = isTransportError(error);
    throw failure;
  }
}
