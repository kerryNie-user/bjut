const SECRET_FIELD = /password|passphrase|secret|token|credential|upass|ddddd/i;
const URL_FIELD = /url|portal/i;

function cleanText(value) {
  return String(value).replace(/[\r\n\t]+/g, " ").replaceAll("]", "\\]").trim();
}

export function sanitizeLogUrl(value) {
  try {
    const url = new URL(String(value));
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return "invalid-url";
  }
}

export function errorSummary(error) {
  return error instanceof Error ? error.message : String(error);
}

export function redactSecrets(value, secrets) {
  let redacted = String(value);
  for (const secret of new Set(secrets.filter((item) => typeof item === "string" && item !== ""))) {
    redacted = redacted.replaceAll(secret, "REDACTED");
  }
  return redacted;
}

function fieldValue(key, value) {
  if (SECRET_FIELD.test(key)) return "REDACTED";
  if (URL_FIELD.test(key)) return sanitizeLogUrl(value);
  if (Array.isArray(value)) return value.map(cleanText).join(" | ");
  return cleanText(value);
}

function formatLine(level, message, fields, now) {
  const context = Object.entries(fields ?? {})
    .filter(([, value]) => value !== undefined && (!Array.isArray(value) || value.length > 0))
    .map(([key, value]) => ` [${key}=${fieldValue(key, value)}]`)
    .join("");
  return `${now().toISOString()} ${level} ${cleanText(message)}${context}`;
}

export function createLogger(io = console, { now = () => new Date() } = {}) {
  return {
    log(message, fields) {
      io.log(formatLine("INFO", message, fields, now));
    },
    error(message, fields) {
      io.error(formatLine("ERROR", message, fields, now));
    },
  };
}
