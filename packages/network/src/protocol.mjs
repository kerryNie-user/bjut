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

export async function fetchText(
  url,
  { fetchImpl = fetch, timeout = 5_000, redirect = "manual", method = "GET" } = {},
) {
  try {
    const response = await fetchImpl(url, {
      method,
      redirect,
      signal: AbortSignal.timeout(timeout),
      headers: { "user-agent": "BJUTNetwork/0.1" },
    });
    const body = method === "HEAD" ? "" : (await response.text()).slice(0, 1024 * 1024);
    return { response, body };
  } catch (error) {
    throw new Error(`Network request failed: ${error.name === "TimeoutError" ? "timeout" : "unreachable"}`);
  }
}
