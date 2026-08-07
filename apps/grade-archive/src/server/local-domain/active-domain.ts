import { readFileSync } from "node:fs";

import { normalizeLocalDomain } from "./domain.js";

const defaultDomainPath = "/Library/Application Support/BJUTApp/domain";

export function readActiveLocalDomain(path = defaultDomainPath): string {
  try {
    return normalizeLocalDomain(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "bjut.com";
    throw error;
  }
}
