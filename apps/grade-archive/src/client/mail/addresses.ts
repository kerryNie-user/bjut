const addr = /^[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
export function validAddress(value: string) {
  if (!addr.test(value) || value.length > 254) return false;
  const [user = "", domain = ""] = value.split("@");
  return user.length <= 64 && !user.startsWith(".") && !user.endsWith(".") && !user.includes("..")
    && domain.split(".").every(label => label.length <= 63 && !label.startsWith("-") && !label.endsWith("-"));
}

// Only split a single unambiguous display name and address. Reply routing
// still uses the original headers, including Reply-To.
export function contact(value: string) {
  const raw = value.trim();
  const parts = /^([^<>]*)<([^<>@\s]+@[^<>@\s]+)>$/.exec(raw);
  if (!parts) return { name: raw, address: "" };
  const [, label = "", address = ""] = parts;
  const name = label.trim().replace(/^"(.+)"$/, "$1").trim();
  return name && name.toLowerCase() !== address.toLowerCase() ? { name, address } : { name: address, address: "" };
}

// A quoted display name may contain commas or even another address.
// Only the address inside brackets or an entire bare address is trusted.
export function headerList(values: string[], seen = new Set<string>()) {
  const result: string[] = [];
  for (const value of values) {
    if (/[\r\n\0]/.test(value)) continue;
    for (const token of value.match(/(?:[^,;，；"]|"(?:[^"\\]|\\.)*")+/g) ?? []) {
      const email = (token.match(/<([^<>]+)>\s*$/)?.[1] ?? token).trim();
      const key = email.toLowerCase();
      if (!validAddress(email) || seen.has(key)) continue;
      seen.add(key);
      result.push(email);
    }
  }
  return result;
}
