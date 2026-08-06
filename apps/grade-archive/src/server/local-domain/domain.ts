const hostnamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function normalizeLocalDomain(value: string): string {
  const domain = value.trim().toLowerCase();
  if (domain.length > 253 || !hostnamePattern.test(domain) || isIpv4(domain)) {
    throw new Error("本地域名无效");
  }
  return domain;
}

function isIpv4(value: string): boolean {
  const labels = value.split(".");
  return labels.length === 4 && labels.every((label) => /^\d+$/.test(label) && Number(label) <= 255);
}
